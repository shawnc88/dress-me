import { createServer, type IncomingMessage } from 'http';
import type { AddressInfo } from 'net';

// A local stand-in for Stripe Identity: the same addresses, the same rules
// about what may be canceled, erased or read with which key. The real Stripe
// package talks to it over HTTP, so names and formats are the real ones.

type Status = 'requires_input' | 'processing' | 'verified' | 'canceled';
interface Dob { year: number; month: number; day: number }

export async function startFakeStripe(listen = 0) {
  const sessions = new Map<string, any>();
  const byKey = new Map<string, { status: number; body: any }>();
  const calls: { method: string; path: string; key: string; idempotencyKey?: string; body: URLSearchParams }[] = [];
  const control = { down: false, refuseCreate: false, breakCreate: false, badIdentityKey: false, slowMs: 0 };
  let n = 0;

  const read = (req: IncomingMessage) => new Promise<string>((done) => {
    let text = '';
    req.on('data', (d) => { text += d; });
    req.on('end', () => done(text));
  });
  const problem = (status: number, code: string, message: string) => ({ status, body: { error: { type: 'invalid_request_error', code, message } } });
  /** What Stripe shows of a session. A link only while something can still be handed in, and new each time. */
  const show = (s: any, dob = false) => {
    const { dob: birth, ...rest } = s;
    return {
      ...rest,
      url: s.status === 'requires_input' && !s.redaction ? `https://verify.stripe.com/start/link_${++n}` : null,
      ...(dob ? { verified_outputs: { dob: s.redaction ? { year: 1, month: 1, day: 1 } : birth } } : {}),
    };
  };

  function answer(method: string, path: string, key: string, body: URLSearchParams, expand: string[]) {
    const [, id, action] = path.match(/^\/v1\/identity\/verification_sessions(?:\/([^/]+)(?:\/(\w+))?)?$/) ?? [];
    if (method === 'POST' && path === '/v1/identity/verification_sessions') {
      if (control.breakCreate) return problem(500, 'api_error', 'Something went wrong at Stripe.');
      if (control.refuseCreate) return problem(400, 'identity_not_active', 'Your account is not set up to use Identity.');
      const s = {
        id: `vs_${Date.now()}_${++n}`, object: 'identity.verification_session', status: 'requires_input' as Status, type: body.get('type'),
        client_reference_id: body.get('client_reference_id'), metadata: { kind: body.get('metadata[kind]') }, return_url: body.get('return_url'),
        options: { document: { require_live_capture: body.get('options[document][require_live_capture]') === 'true', require_matching_selfie: body.get('options[document][require_matching_selfie]') === 'true' } },
        last_error: null, last_verification_report: null, redaction: null, livemode: false, created: Math.floor(Date.now() / 1000),
      };
      sessions.set(s.id, s);
      return { status: 200, body: show(s) };
    }
    const s = id && sessions.get(id);
    if (!s) return problem(404, 'resource_missing', 'No such verification session');
    if (!action) {
      const dob = expand.includes('verified_outputs.dob');
      if (dob && (!key.startsWith('rk_') || control.badIdentityKey)) return problem(403, 'more_permissions_required', 'This key may not read that.');
      return { status: 200, body: show(s, dob) };
    }
    if (action === 'cancel') {
      if (s.status !== 'requires_input') return problem(400, 'verification_session_wrong_state', 'It cannot be canceled now.');
      s.status = 'canceled';
    }
    if (action === 'redact') {
      if (s.status === 'processing') return problem(400, 'verification_session_wrong_state', 'It cannot be redacted now.');
      if (s.status === 'requires_input') s.status = 'canceled';
      Object.assign(s, { redaction: { status: 'processing' }, metadata: {}, dob: undefined });
    }
    return { status: 200, body: show(s) };
  }

  const server = createServer(async (req, res) => {
    const text = await read(req);
    const at = new URL(req.url!, 'http://x');
    const idempotencyKey = req.headers['idempotency-key'] as string | undefined;
    const key = String(req.headers.authorization ?? '').replace('Bearer ', '');
    const body = new URLSearchParams(text);
    calls.push({ method: req.method!, path: at.pathname, key, idempotencyKey, body });
    if (control.slowMs) await new Promise((r) => setTimeout(r, control.slowMs));
    if (control.down) { req.socket.destroy(); return; }
    const expand = [...at.searchParams].filter(([k]) => k.startsWith('expand')).map(([, v]) => v);
    // Every POST carries a key; the package makes one up when it is given none.
    const again = req.method === 'POST' && idempotencyKey ? byKey.get(idempotencyKey) : undefined;
    const reply = again ?? answer(req.method!, at.pathname, key, body, expand);
    if (req.method === 'POST' && idempotencyKey) byKey.set(idempotencyKey, reply);
    res.writeHead(reply.status, { 'content-type': 'application/json' }).end(JSON.stringify(reply.body));
  });
  await new Promise<void>((r) => server.listen(listen, '127.0.0.1', r));

  return {
    port: (server.address() as AddressInfo).port,
    sessions, calls, control,
    /** The person hands in their ID; nothing is decided yet. */
    submit(id: string) { Object.assign(sessions.get(id), { status: 'processing', last_error: null }); },
    /** Stripe is done looking. Without a code it passed. */
    finish(id: string, { code, dob }: { code?: string; dob?: Dob } = {}) {
      Object.assign(sessions.get(id), {
        status: code ? 'requires_input' : 'verified', last_error: code ? { code, reason: 'words from Stripe' } : null,
        last_verification_report: `vr_${++n}`, dob,
      });
    },
    /** They left, or said no, before handing anything in: no result, nothing to pay. */
    leave(id: string, code: string) { Object.assign(sessions.get(id), { last_error: { code, reason: 'words from Stripe' } }); },
    stop: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }),
  };
}
export type FakeStripe = Awaited<ReturnType<typeof startFakeStripe>>;
