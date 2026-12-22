import { afterEach, describe, expect, it } from 'vitest';
import crypto from 'crypto';
import {
  assertAppleTransactionAllowed,
  verifyAppleCertificateChain,
  verifyAppleNotification,
  verifyAppleTransaction,
} from '../../server/src/services/appleIap';
import { env, stripeWebhookSecrets } from '../../server/src/config/env';
import { APPLE_REAL_CHAIN } from '../fixtures/appleRealChain';
import { INTERMEDIATE_OID, LEAF_OID, makeCert, makeChain, newKey, signJws } from '../helpers/appleTestChain';

const DAY = 24 * 60 * 60 * 1000;
const tx = (over = {}) => ({
  transactionId: '200', originalTransactionId: '100', productId: 'bwm_threads_500',
  bundleId: 'me.bewithmeapp.app', purchaseDate: Date.now(), type: 'Consumable',
  environment: 'Production', signedDate: Date.now(), ...over,
});
const good = makeChain();
const trust = { trustedRootSha256: good.rootSha256 };
const code = (fn: () => unknown) => {
  try { fn(); } catch (err: any) { return err.code; }
  return 'ACCEPTED';
};

describe('Apple certificate chain', () => {
  it('accepts the genuine Apple chain against the pinned root', () => {
    const key = verifyAppleCertificateChain(APPLE_REAL_CHAIN, new Date('2025-11-01'));
    expect(key.asymmetricKeyDetails?.namedCurve).toBe('prime256v1');
  });

  it('refuses the genuine chain outside its validity dates', () => {
    expect(code(() => verifyAppleCertificateChain(APPLE_REAL_CHAIN, new Date('2028-01-01')))).toBe('INVALID_CHAIN');
  });

  it('refuses a self-made leaf placed on top of the genuine Apple certificates', () => {
    const attacker = newKey();
    const issuer = 'Apple Worldwide Developer Relations Certification Authority';
    const leaf = makeCert({ subject: 'Leaf', issuer, key: attacker, signWith: attacker, markers: [LEAF_OID] });
    const jws = signJws(tx(), [leaf, APPLE_REAL_CHAIN[1], APPLE_REAL_CHAIN[2]], attacker);
    expect(code(() => verifyAppleTransaction(jws))).toBe('INVALID_CHAIN');
  });

  const attacker = newKey();
  const forgedLeaf = makeCert({ subject: 'Leaf', issuer: 'Intermediate', key: attacker, signWith: attacker, markers: [LEAF_OID] });
  const bad: Record<string, () => [unknown, ReturnType<typeof newKey>]> = {
    'missing x5c': () => [undefined, good.leafKey],
    'two certificates': () => [good.x5c.slice(0, 2), good.leafKey],
    'four certificates': () => [[...good.x5c, good.x5c[2]], good.leafKey],
    'garbage intermediate': () => [[good.x5c[0], Buffer.from('garbage').toString('base64'), good.x5c[2]], good.leafKey],
    'garbage intermediate under a forged leaf': () => [[forgedLeaf, 'AAAA', good.x5c[2]], attacker],
    'forged leaf with a copied issuer name': () => [[forgedLeaf, good.x5c[1], good.x5c[2]], attacker],
    'root as its own intermediate': () => [[good.x5c[0], good.x5c[2], good.x5c[2]], good.leafKey],
  };
  for (const [label, build] of Object.entries(bad)) {
    it(`refuses ${label}`, () => {
      const [x5c, key] = build();
      expect(code(() => verifyAppleTransaction(signJws(tx(), x5c, key), trust))).toBe('INVALID_CHAIN');
    });
  }

  const shapes: Record<string, Parameters<typeof makeChain>[0]> = {
    'a leaf without the App Store marker': { leaf: { markers: [] } },
    'the marker only in the leaf subject name': { leaf: { markers: [], subject: LEAF_OID } },
    'an intermediate without the WWDR marker': { intermediate: { markers: [] } },
    'an intermediate that is not a CA': { intermediate: { ca: false, markers: [INTERMEDIATE_OID] } },
    'a leaf that is a CA': { leaf: { ca: true, markers: [LEAF_OID] } },
    'a P-384 leaf key': { leaf: { key: newKey('P-384') } },
    'an expired intermediate': { intermediate: { to: new Date('2025-01-01') } },
  };
  for (const [label, over] of Object.entries(shapes)) {
    it(`refuses ${label}`, () => {
      const chain = makeChain(over);
      const jws = signJws(tx(), chain.x5c, chain.leafKey);
      expect(code(() => verifyAppleTransaction(jws, { trustedRootSha256: chain.rootSha256 }))).toBe('INVALID_CHAIN');
    });
  }

  it('refuses a complete, consistent chain under another root, even outside production', () => {
    expect(code(() => verifyAppleTransaction(signJws(tx(), good.x5c, good.leafKey)))).toBe('INVALID_CHAIN');
  });
});

describe('Apple JWS', () => {
  it('accepts a valid transaction and surfaces its fields', () => {
    const jws = signJws(tx({ appAccountToken: 'tok', revocationDate: 5 }), good.x5c, good.leafKey);
    expect(verifyAppleTransaction(jws, trust)).toMatchObject({
      transactionId: '200', environment: 'Production', bundleId: 'me.bewithmeapp.app',
      appAccountToken: 'tok', revocationDate: 5, signedDate: expect.any(Number), quantity: 1,
    });
  });

  it('accepts an old transaction whose leaf expired after signing', () => {
    const chain = makeChain({ leaf: { to: new Date(Date.now() - DAY) } });
    const opts = { trustedRootSha256: chain.rootSha256 };
    const sign = (over: object) => signJws(tx(over), chain.x5c, chain.leafKey);
    expect(code(() => verifyAppleTransaction(sign({ signedDate: Date.now() - 2 * DAY }), opts))).toBe('ACCEPTED');
    expect(code(() => verifyAppleTransaction(sign({}), opts))).toBe('INVALID_CHAIN');
    expect(code(() => verifyAppleTransaction(sign({ signedDate: undefined }), opts))).toBe('INVALID_CHAIN');
  });

  it('refuses a tampered payload, a wrong key and a wrong alg', () => {
    const [h, , s] = signJws(tx(), good.x5c, good.leafKey).split('.');
    const p = Buffer.from(JSON.stringify(tx({ productId: 'bwm_threads_8000' }))).toString('base64url');
    expect(code(() => verifyAppleTransaction(`${h}.${p}.${s}`, trust))).toBe('INVALID_SIGNATURE');
    expect(code(() => verifyAppleTransaction(`${h}.${p}.`, trust))).toBe('INVALID_SIGNATURE');
    expect(code(() => verifyAppleTransaction(signJws(tx(), good.x5c, newKey()), trust))).toBe('INVALID_SIGNATURE');
    for (const alg of ['none', 'HS256', 'ES384']) {
      expect(code(() => verifyAppleTransaction(signJws(tx(), good.x5c, good.leafKey, alg), trust))).toBe('INVALID_JWS');
    }
    expect(code(() => verifyAppleTransaction('nope', trust))).toBe('INVALID_JWS');
    expect(code(() => verifyAppleTransaction(signJws(tx({ signedDate: Date.now() + DAY }), good.x5c, good.leafKey), trust))).toBe('INVALID_PAYLOAD');
  });

  it('verifies every part of a notification', () => {
    const sign = (v: unknown, key = good.leafKey) => signJws(v, good.x5c, key);
    const note = (data: object, key = good.leafKey) =>
      sign({ notificationType: 'REFUND', notificationUUID: 'u1', signedDate: Date.now(), data }, key);
    const inner = sign(tx({ environment: undefined }));
    const run = (jws: string) => code(() => verifyAppleNotification(jws, trust));

    const ok = verifyAppleNotification(
      note({ environment: 'Sandbox', signedTransactionInfo: inner, signedRenewalInfo: sign({ autoRenewStatus: 1 }) }), trust);
    expect(ok).toMatchObject({ notificationUUID: 'u1', transaction: { environment: 'Sandbox' }, renewalInfo: { autoRenewStatus: 1 } });

    expect(run(note({ signedTransactionInfo: inner }, newKey()))).toBe('INVALID_SIGNATURE');
    expect(run(note({ signedTransactionInfo: sign(tx(), newKey()) }))).toBe('INVALID_SIGNATURE');
    expect(run(note({ signedTransactionInfo: inner, signedRenewalInfo: sign({}, newKey()) }))).toBe('INVALID_SIGNATURE');
    expect(run(note({ environment: 'Sandbox', signedTransactionInfo: sign(tx()) }))).toBe('INVALID_PAYLOAD');
    expect(run(note({}))).toBe('NO_TRANSACTION');
  });
});

describe('Apple purchase policy', () => {
  const nodeEnv = env.NODE_ENV;
  afterEach(() => { env.NODE_ENV = nodeEnv; });
  const check = (over: object, username?: string, opts = {}) =>
    code(() => assertAppleTransactionAllowed(tx(over), username ? { username } : null, opts));

  it('limits sandbox purchases in production to the named accounts', () => {
    env.NODE_ENV = 'production';
    expect(check({}, 'anyone')).toBe('ACCEPTED');
    expect(check({ environment: 'Sandbox' }, 'appreviewer')).toBe('ACCEPTED');
    expect(check({ environment: 'Sandbox' }, 'AppReviewer')).toBe('APPLE_SANDBOX_REFUSED');
    expect(check({ environment: 'Sandbox' }, 'anyone')).toBe('APPLE_SANDBOX_REFUSED');
    expect(check({ environment: 'Sandbox' })).toBe('APPLE_SANDBOX_REFUSED');
    expect(check({ environment: undefined }, 'appreviewer')).toBe('APPLE_SANDBOX_REFUSED');
    expect(check({ environment: 'Xcode' }, 'appreviewer')).toBe('APPLE_SANDBOX_REFUSED');
  });

  it('allows sandbox elsewhere, but always checks bundle and revocation', () => {
    expect(check({ environment: 'Sandbox' }, 'anyone')).toBe('ACCEPTED');
    expect(check({ bundleId: 'other.app' }, 'anyone')).toBe('APPLE_BUNDLE_MISMATCH');
    expect(check({ bundleId: undefined }, 'anyone')).toBe('APPLE_BUNDLE_MISMATCH');
    expect(check({ revocationDate: 1 }, 'anyone')).toBe('APPLE_REVOKED');
    expect(check({ revocationDate: 1 }, 'anyone', { allowRevoked: true })).toBe('ACCEPTED');
  });

  it('never takes a custom trusted root in production', () => {
    env.NODE_ENV = 'production';
    expect(code(() => verifyAppleTransaction(signJws(tx(), good.x5c, good.leafKey), trust))).toBe('INVALID_CHAIN');
  });

  it('splits several Stripe webhook secrets', () => {
    expect(stripeWebhookSecrets(' whsec_a, whsec_b ,')).toEqual(['whsec_a', 'whsec_b']);
    expect(stripeWebhookSecrets('')).toEqual([]);
    expect(crypto.createHash('sha256').update(Buffer.from(APPLE_REAL_CHAIN[2], 'base64')).digest('hex')).toMatch(/^63343abf/);
  });
});
