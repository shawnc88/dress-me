import crypto from 'crypto';
import { env } from '../config/env';
import { AppError } from '../middleware/error';

// ─── Apple signed data (StoreKit 2 transactions, Server Notifications V2) ──
//
// Everything Apple signs arrives as an ES256 JWS whose x5c header carries
// exactly [leaf, intermediate, root]. A payload is trusted only when that
// chain ends at the pinned root and every link checks out. There is no
// "decode anyway" path: any failure throws, in every environment.

/** SHA-256 of Apple Root CA - G3 (https://www.apple.com/certificateauthority/). */
export const APPLE_ROOT_CA_G3_SHA256 =
  '63343abfb89a6a03ebb57e9b3f5fa7be7c4f5c756f3017b3a8c488c3653e9179';

// Marker extensions Apple puts on certificates issued for this purpose. Without
// them any other certificate under the same root would be accepted.
const LEAF_MARKER_OID = '1.2.840.113635.100.6.11.1';
const INTERMEDIATE_MARKER_OID = '1.2.840.113635.100.6.2.1';

const MAX_CLOCK_SKEW_MS = 60 * 60 * 1000;

export type AppleIapErrorCode =
  | 'INVALID_JWS'
  | 'INVALID_CHAIN'
  | 'INVALID_SIGNATURE'
  | 'INVALID_PAYLOAD'
  /** Genuine Apple notification that carries no transaction (TEST, summaries). */
  | 'NO_TRANSACTION';

export class AppleIapError extends Error {
  constructor(
    public code: AppleIapErrorCode,
    message: string,
    public notification?: { notificationType: string; subtype?: string; notificationUUID: string },
  ) {
    super(message);
    Object.setPrototypeOf(this, AppleIapError.prototype);
  }
}

export interface AppleVerifyOptions {
  /** Test seam: SHA-256 (hex) of a throwaway root. Refused in production. */
  trustedRootSha256?: string;
}

// ─── Certificates ─────────────────────────────────────────────────────────

/** One DER element starting at `offset`. Lengths are bounds-checked. */
function readDer(buf: Buffer, offset: number, limit: number) {
  if (offset + 2 > limit) throw new Error('Truncated DER');
  const tag = buf[offset];
  let length = buf[offset + 1];
  let start = offset + 2;
  if (length & 0x80) {
    const count = length & 0x7f;
    if (count === 0 || count > 4 || start + count > limit) throw new Error('Bad DER length');
    length = buf.readUIntBE(start, count);
    start += count;
  }
  const end = start + length;
  if (end > limit) throw new Error('Truncated DER');
  return { tag, start, end };
}

function derChildren(buf: Buffer, start: number, end: number) {
  const out: ReturnType<typeof readDer>[] = [];
  for (let at = start; at < end; ) {
    const el = readDer(buf, at, end);
    out.push(el);
    at = el.end;
  }
  return out;
}

function encodeOid(oid: string): string {
  const [a, b, ...rest] = oid.split('.').map(Number);
  const bytes: number[] = [a * 40 + b];
  for (const part of rest) {
    const chunk = [part & 0x7f];
    for (let v = Math.floor(part / 128); v > 0; v = Math.floor(v / 128)) chunk.unshift((v & 0x7f) | 0x80);
    bytes.push(...chunk);
  }
  return Buffer.from(bytes).toString('hex');
}

/**
 * Is this OID one of the certificate's extensions? Node does not expose
 * extensions, so walk Certificate → tbsCertificate → [3] → SEQUENCE. A plain
 * byte search would also match the OID inside a subject name.
 */
function hasExtension(cert: crypto.X509Certificate, oid: string): boolean {
  const der = cert.raw;
  const wanted = encodeOid(oid);
  const outer = readDer(der, 0, der.length);
  const tbs = readDer(der, outer.start, outer.end);
  const wrapper = derChildren(der, tbs.start, tbs.end).find((el) => el.tag === 0xa3);
  if (!wrapper) return false;
  const list = readDer(der, wrapper.start, wrapper.end);
  return derChildren(der, list.start, list.end).some((ext) => {
    const id = readDer(der, ext.start, ext.end);
    return id.tag === 0x06 && der.subarray(id.start, id.end).toString('hex') === wanted;
  });
}

/**
 * Verify an x5c chain and return the leaf's public key.
 *
 * `at` is the moment the certificates must have been valid. Callers pass the
 * payload's signedDate: Apple rotates leaf certificates, so a transaction
 * signed two years ago legitimately carries one that has since expired.
 */
export function verifyAppleCertificateChain(
  x5c: unknown,
  at: Date,
  options: AppleVerifyOptions = {},
): crypto.KeyObject {
  const fail = (message: string): never => {
    throw new AppleIapError('INVALID_CHAIN', message);
  };
  if (options.trustedRootSha256 && env.NODE_ENV === 'production') {
    fail('Custom trusted root is not allowed in production');
  }
  if (!Array.isArray(x5c) || x5c.length !== 3 || !x5c.every((c) => typeof c === 'string' && c)) {
    fail('x5c must hold exactly leaf, intermediate and root');
  }
  if (Number.isNaN(at.getTime())) fail('Invalid signing date');

  try {
    const [leaf, intermediate, root] = (x5c as string[]).map((c) => {
      const der = Buffer.from(c, 'base64');
      const cert = new crypto.X509Certificate(der);
      if (!cert.raw.equals(der)) fail('Certificate is not plain DER');
      return cert;
    });

    const rootSha256 = crypto.createHash('sha256').update(root.raw).digest('hex');
    if (rootSha256 !== (options.trustedRootSha256 ?? APPLE_ROOT_CA_G3_SHA256).toLowerCase()) {
      fail('Root certificate is not the pinned Apple root');
    }

    // checkIssued only compares names and key ids; verify() is the actual
    // signature check. Both are needed.
    for (const [cert, issuer] of [[leaf, intermediate], [intermediate, root], [root, root]]) {
      if (!issuer.ca) fail('Issuer is not a certificate authority');
      if (!cert.checkIssued(issuer)) fail('Certificate chain is broken');
      if (!cert.verify(issuer.publicKey)) fail('Certificate signature is invalid');
      if (at < new Date(cert.validFrom) || at > new Date(cert.validTo)) {
        fail('Certificate was not valid at signing time');
      }
    }

    if (leaf.ca) fail('Leaf must not be a certificate authority');
    if (!hasExtension(leaf, LEAF_MARKER_OID)) fail('Leaf is not an App Store signing certificate');
    if (!hasExtension(intermediate, INTERMEDIATE_MARKER_OID)) {
      fail('Intermediate is not an Apple WWDR certificate');
    }

    const key = leaf.publicKey;
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
      fail('Leaf key is not P-256');
    }
    return key;
  } catch (err: any) {
    if (err instanceof AppleIapError) throw err;
    return fail(`Unreadable certificate chain: ${err?.message || err}`);
  }
}

// ─── JWS ──────────────────────────────────────────────────────────────────

/** Verify a JWS end to end and return its payload. Throws AppleIapError. */
function verifyJWS(token: unknown, options: AppleVerifyOptions): any {
  if (typeof token !== 'string') throw new AppleIapError('INVALID_JWS', 'JWS must be a string');
  const parts = token.split('.');
  if (parts.length !== 3) throw new AppleIapError('INVALID_JWS', 'Invalid JWS format: expected 3 parts');

  let header: any;
  let payload: any;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf-8'));
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8'));
  } catch {
    throw new AppleIapError('INVALID_JWS', 'JWS is not valid JSON');
  }
  if (header?.alg !== 'ES256') throw new AppleIapError('INVALID_JWS', 'JWS alg must be ES256');
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new AppleIapError('INVALID_PAYLOAD', 'JWS payload is not an object');
  }

  // signedDate is read before the signature is checked, but it only picks the
  // date for the certificate check — it is covered by the signature below.
  const now = Date.now();
  let at = now;
  if (payload.signedDate !== undefined) {
    if (typeof payload.signedDate !== 'number' || payload.signedDate > now + MAX_CLOCK_SKEW_MS) {
      throw new AppleIapError('INVALID_PAYLOAD', 'signedDate is not usable');
    }
    at = payload.signedDate;
  }
  const publicKey = verifyAppleCertificateChain(header.x5c, new Date(at), options);

  // ES256 signatures are raw IEEE-P1363 (r‖s, 64 bytes), NOT DER. Node
  // defaults to DER for EC keys, so without dsaEncoding every genuine Apple
  // payload would fail.
  const signature = Buffer.from(parts[2], 'base64url');
  const valid =
    signature.length === 64 &&
    crypto.verify(
      'sha256',
      Buffer.from(`${parts[0]}.${parts[1]}`),
      { key: publicKey, dsaEncoding: 'ieee-p1363' },
      signature,
    );
  if (!valid) throw new AppleIapError('INVALID_SIGNATURE', 'Invalid JWS signature');
  return payload;
}

export interface VerifiedAppleTransaction {
  originalTransactionId: string;
  transactionId: string;
  productId: string;
  bundleId: string;
  expiresDate?: number;
  purchaseDate: number;
  appAccountToken?: string;
  type: string;
  /** 'Production' | 'Sandbox' — undefined is refused in production. */
  environment?: string;
  /** Set once Apple refunded or revoked the purchase (ms). */
  revocationDate?: number;
  revocationReason?: number;
  /** What was charged, in thousandths of `currency`. Absent on older payloads. */
  price?: number;
  currency?: string;
  /** When Apple signed this copy (ms) — orders events for the same purchase. */
  signedDate?: number;
  quantity: number;
}

export interface VerifiedAppleNotification {
  notificationType: string;
  subtype?: string;
  notificationUUID: string;
  signedDate?: number;
  transaction: VerifiedAppleTransaction;
  renewalInfo?: any;
}

function toTransaction(tx: any): VerifiedAppleTransaction {
  for (const field of ['originalTransactionId', 'transactionId', 'productId', 'bundleId']) {
    if (typeof tx[field] !== 'string' || !tx[field]) {
      throw new AppleIapError('INVALID_PAYLOAD', `Transaction is missing ${field}`);
    }
  }
  return {
    originalTransactionId: tx.originalTransactionId,
    transactionId: tx.transactionId,
    productId: tx.productId,
    bundleId: tx.bundleId,
    expiresDate: tx.expiresDate,
    purchaseDate: tx.purchaseDate,
    appAccountToken: tx.appAccountToken,
    type: tx.type,
    environment: tx.environment,
    revocationDate: tx.revocationDate,
    revocationReason: tx.revocationReason,
    price: Number.isFinite(tx.price) && tx.price >= 0 ? tx.price : undefined,
    currency: tx.currency,
    signedDate: tx.signedDate,
    quantity: Number.isInteger(tx.quantity) && tx.quantity > 0 ? tx.quantity : 1,
  };
}

/**
 * Verify an App Store Server Notification V2 signedPayload: the outer JWS,
 * then the transaction and (when present) renewal info inside it, each with
 * its own chain and signature.
 *
 * Throws AppleIapError. `NO_TRANSACTION` means the notification is genuine but
 * has nothing to act on (Apple's TEST ping, for one): acknowledge it with 200.
 */
export function verifyAppleNotification(
  signedPayload: string,
  options: AppleVerifyOptions = {},
): VerifiedAppleNotification {
  const outer = verifyJWS(signedPayload, options);
  const { notificationType, subtype, data } = outer;
  const notificationUUID = outer.notificationUUID || '';

  if (!data?.signedTransactionInfo) {
    throw new AppleIapError('NO_TRANSACTION', 'Notification carries no transaction', {
      notificationType,
      subtype,
      notificationUUID,
    });
  }

  const transaction = toTransaction(verifyJWS(data.signedTransactionInfo, options));
  if (
    (data.bundleId && data.bundleId !== transaction.bundleId) ||
    (data.environment && transaction.environment && data.environment !== transaction.environment)
  ) {
    throw new AppleIapError('INVALID_PAYLOAD', 'Notification and transaction disagree');
  }
  transaction.environment ??= data.environment;

  return {
    notificationType,
    subtype,
    notificationUUID,
    signedDate: outer.signedDate,
    transaction,
    renewalInfo: data.signedRenewalInfo ? verifyJWS(data.signedRenewalInfo, options) : undefined,
  };
}

/** Verify a signed transaction the client got from StoreKit 2. Throws AppleIapError. */
export function verifyAppleTransaction(
  signedTransaction: string,
  options: AppleVerifyOptions = {},
): VerifiedAppleTransaction {
  return toTransaction(verifyJWS(signedTransaction, options));
}

// ─── Policy ───────────────────────────────────────────────────────────────

export interface ApplePolicyOptions {
  /** REFUND / REVOKE handling needs to accept revoked transactions. */
  allowRevoked?: boolean;
}

/**
 * May this verified transaction be honoured for this account? A valid
 * signature only proves Apple signed it; this decides whether we act on it.
 * Throws AppError 403 with APPLE_BUNDLE_MISMATCH, APPLE_SANDBOX_REFUSED or
 * APPLE_REVOKED.
 *
 * App Review and TestFlight buy in Apple's sandbox against production, so
 * sandbox is allowed there for the named accounts only. Usernames are compared
 * exactly: they are case-sensitive in the database, so a looser match would
 * let someone register a look-alike.
 */
export function assertAppleTransactionAllowed(
  tx: Pick<VerifiedAppleTransaction, 'bundleId' | 'environment' | 'revocationDate'>,
  user: { username: string } | null | undefined,
  options: ApplePolicyOptions = {},
): void {
  if (tx.bundleId !== env.IOS_BUNDLE_ID) {
    throw new AppError(403, 'This purchase belongs to a different app.').withCode('APPLE_BUNDLE_MISMATCH');
  }
  if (env.NODE_ENV === 'production' && tx.environment !== 'Production') {
    const allowed =
      tx.environment === 'Sandbox' && !!user && env.APPLE_SANDBOX_USERNAMES.includes(user.username);
    if (!allowed) {
      throw new AppError(403, 'Test purchases can’t be used on this account.').withCode('APPLE_SANDBOX_REFUSED');
    }
  }
  if (tx.revocationDate && !options.allowRevoked) {
    throw new AppError(403, 'This purchase was refunded.').withCode('APPLE_REVOKED');
  }
}
