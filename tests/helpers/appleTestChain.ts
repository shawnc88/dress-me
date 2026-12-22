import crypto from 'crypto';

// Builds throwaway certificate chains shaped like Apple's, so the verifier can
// be tested against real signatures (good and forged) with no fixture keys.

type Key = crypto.KeyPairKeyObjectResult;

export const LEAF_OID = '1.2.840.113635.100.6.11.1';
export const INTERMEDIATE_OID = '1.2.840.113635.100.6.2.1';

export const newKey = (namedCurve = 'P-256'): Key => crypto.generateKeyPairSync('ec', { namedCurve });

const der = (tag: number, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  const n = body.length;
  const len = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 0xff];
  return Buffer.concat([Buffer.from([tag, ...len]), body]);
};
const seq = (...parts: Buffer[]) => der(0x30, ...parts);
const oid = (dotted: string) => {
  const [a, b, ...rest] = dotted.split('.').map(Number);
  const out = [a * 40 + b];
  for (const part of rest) {
    const chunk = [part & 0x7f];
    for (let v = part >> 7; v > 0; v >>= 7) chunk.unshift((v & 0x7f) | 0x80);
    out.push(...chunk);
  }
  return der(0x06, Buffer.from(out));
};
const name = (cn: string) => seq(der(0x31, seq(oid('2.5.4.3'), der(0x0c, Buffer.from(cn)))));
const time = (d: Date) => der(0x18, Buffer.from(d.toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z'));
const ECDSA_SHA256 = seq(oid('1.2.840.10045.4.3.2'));

export interface CertSpec {
  subject: string;
  issuer: string;
  key: Key;
  signWith: Key;
  ca?: boolean;
  markers?: string[];
  from?: Date;
  to?: Date;
}

/** DER certificate as base64, the x5c encoding. */
export function makeCert(spec: CertSpec): string {
  const extensions = [
    seq(oid('2.5.29.19'), der(0x01, Buffer.from([0xff])), der(0x04, seq(...(spec.ca ? [der(0x01, Buffer.from([0xff]))] : [])))),
    ...(spec.markers ?? []).map((m) => seq(oid(m), der(0x04, der(0x05)))),
  ];
  const tbs = seq(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, Buffer.concat([Buffer.from([1]), crypto.randomBytes(8)])),
    ECDSA_SHA256,
    name(spec.issuer),
    seq(time(spec.from ?? new Date('2024-01-01')), time(spec.to ?? new Date('2040-01-01'))),
    name(spec.subject),
    spec.key.publicKey.export({ type: 'spki', format: 'der' }),
    der(0xa3, seq(...extensions)),
  );
  const signature = crypto.sign('sha256', tbs, spec.signWith.privateKey);
  return seq(tbs, ECDSA_SHA256, der(0x03, Buffer.from([0]), signature)).toString('base64');
}

export interface TestChain {
  x5c: string[];
  leafKey: Key;
  rootSha256: string;
  root: Key;
  intermediate: Key;
}

/** A well-formed chain; override any certificate's spec to break it. */
export function makeChain(
  over: { leaf?: Partial<CertSpec>; intermediate?: Partial<CertSpec>; root?: Partial<CertSpec> } = {},
): TestChain {
  const root = newKey();
  const intermediate = newKey();
  const leafKey = over.leaf?.key ?? newKey();
  const x5c = [
    makeCert({ subject: 'Leaf', issuer: 'Intermediate', key: leafKey, signWith: intermediate, markers: [LEAF_OID], ...over.leaf }),
    makeCert({ subject: 'Intermediate', issuer: 'Root', key: intermediate, signWith: root, ca: true, markers: [INTERMEDIATE_OID], ...over.intermediate }),
    makeCert({ subject: 'Root', issuer: 'Root', key: root, signWith: root, ca: true, ...over.root }),
  ];
  const rootSha256 = crypto.createHash('sha256').update(Buffer.from(x5c[2], 'base64')).digest('hex');
  return { x5c, leafKey, rootSha256, root, intermediate };
}

/** Sign a payload the way Apple does (ES256, raw r‖s signature). */
export function signJws(payload: unknown, x5c: unknown, key: Key, alg = 'ES256'): string {
  const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const input = `${part({ alg, x5c })}.${part(payload)}`;
  const sig = crypto.sign('sha256', Buffer.from(input), { key: key.privateKey, dsaEncoding: 'ieee-p1363' });
  return `${input}.${sig.toString('base64url')}`;
}
