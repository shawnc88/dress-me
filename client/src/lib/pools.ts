/**
 * Club pools — one store per room, shared by every surface that shows one.
 *
 * The in-room strip and the pool sheet both need the same live pool, so the
 * socket wiring and the `GET /api/pools/active` fetch live here once (the same
 * shape as lib/plus.ts) instead of twice. Two components mounting `usePool`
 * means one fetch and one set of listeners.
 *
 * Fail closed: until `GET /api/pools/active?streamId=` answers 200 the store
 * reports `available: null`, and a 404 pins it to `false` forever — every pool
 * affordance then renders nothing at all. A room on a server without pools
 * looks exactly like a room with no pool open, never like a broken room.
 *
 * Contract (BUILD-CONTRACT.md → Club pool):
 *   POST /api/pools { streamId, giftType, sendPartial?, attemptId? }
 *   POST /api/pools/:id/chip { threads, attemptId? }
 *   POST /api/pools/:id/close
 *   GET  /api/pools/active?streamId=
 *   sockets pool:opened | pool:progress | pool:fired | pool:refunded → { pool }
 */
import { useEffect, useState } from 'react';
import { getSocket, connectSocket } from '@/utils/socket';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export interface PoolContributor {
  userId: string;
  displayName?: string | null;
  username?: string | null;
  avatarUrl?: string | null;
  threads: number;
}

export interface PoolOpener {
  userId?: string;
  id?: string;
  displayName?: string | null;
  username?: string | null;
  avatarUrl?: string | null;
}

export type PoolStatus = 'OPEN' | 'FIRED' | 'REFUNDED' | 'CLOSED';

export interface Pool {
  id: string;
  giftType: string;
  target: number;
  raised: number;
  expiresAt: string;
  /** Server-sent; with expiresAt it gives the exact window, not an assumed 60s. */
  createdAt?: string;
  status: PoolStatus;
  opener?: PoolOpener | string | null;
  contributors: PoolContributor[];
  /** Present on socket payloads; used as the cross-room guard. */
  streamId?: string;
  sendPartial?: boolean;
  /** The fan club's display name, when the server sends one. */
  clubName?: string | null;
  /** From the `pool:refunded` envelope — the authoritative toast numbers. */
  refundedThreads?: number;
  contributorCount?: number;
}

export interface PoolState {
  /** The pool currently open in this room, or null. */
  pool: Pool | null;
  /** null = still asking · false = this server has no pools · true = live. */
  available: boolean | null;
  /** The last pool that fired here (for the banner). Consumer clears it. */
  fired: Pool | null;
  /** The last pool that fell short here (for the toast). Consumer clears it. */
  refunded: Pool | null;
}

/** A write that either moved the pool or explains itself. */
export type PoolResult =
  | {
      ok: true;
      pool: Pool | null;
      balance?: number;
      fired?: boolean;
      /** An earlier try had already gone through. Nothing new happened. */
      duplicate?: boolean;
    }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
      balance?: number;
      needed?: number;
      /** POOL_COOLDOWN — how long before another pool may open. */
      retryAfterMs?: number;
      minChip?: number;
    };

const EMPTY: PoolState = { pool: null, available: null, fired: null, refunded: null };

interface Entry {
  state: PoolState;
  listeners: Set<(s: PoolState) => void>;
  refs: number;
  wired: boolean;
  fetched: boolean;
}

const rooms = new Map<string, Entry>();

function entry(streamId: string): Entry {
  let e = rooms.get(streamId);
  if (!e) {
    e = { state: EMPTY, listeners: new Set(), refs: 0, wired: false, fetched: false };
    rooms.set(streamId, e);
  }
  return e;
}

function set(streamId: string, patch: Partial<PoolState>) {
  const e = entry(streamId);
  e.state = { ...e.state, ...patch };
  e.listeners.forEach((l) => {
    try { l(e.state); } catch {}
  });
}

function token(): string | null {
  if (typeof window === 'undefined') return null;
  try { return localStorage.getItem('token'); } catch { return null; }
}

/** Normalize anything the server calls a pool into the client shape. */
function normalize(raw: any): Pool | null {
  const envelope = raw && typeof raw === 'object' ? raw : null;
  const p = raw?.pool ?? raw;
  if (!p || typeof p !== 'object' || !p.id) return null;
  const contributors: PoolContributor[] = Array.isArray(p.contributors)
    ? p.contributors
        .filter((c: any) => c && (c.userId || c.id))
        .map((c: any) => ({
          userId: String(c.userId ?? c.id),
          displayName: c.displayName ?? c.name ?? null,
          username: c.username ?? null,
          avatarUrl: c.avatarUrl ?? null,
          threads: Number(c.threads ?? c.amount ?? 0) || 0,
        }))
    : [];
  return {
    id: String(p.id),
    giftType: String(p.giftType || 'crown'),
    target: Number(p.target) || 0,
    raised: Number(p.raised) || 0,
    expiresAt: typeof p.expiresAt === 'string' ? p.expiresAt : new Date(p.expiresAt ?? Date.now()).toISOString(),
    ...(p.createdAt ? { createdAt: String(p.createdAt) } : {}),
    status: (p.status as PoolStatus) || 'OPEN',
    opener: p.opener ?? null,
    contributors,
    streamId: p.streamId ? String(p.streamId) : undefined,
    sendPartial: !!p.sendPartial,
    clubName: p.clubName ?? null,
    // `pool:refunded` reports the refund on the ENVELOPE, not the pool: once
    // the threads are back, `raised` is no longer what went out.
    ...(Number.isFinite(Number(envelope?.refundedThreads))
      ? { refundedThreads: Number(envelope.refundedThreads) }
      : {}),
    ...(Number.isFinite(Number(envelope?.contributorCount))
      ? { contributorCount: Number(envelope.contributorCount) }
      : {}),
  };
}

async function readError(res: Response): Promise<{
  status: number;
  code: string;
  message: string;
  balance?: number;
  needed?: number;
  retryAfterMs?: number;
  minChip?: number;
}> {
  const body = await res.json().catch(() => null as any);
  const num = (...keys: string[]) => {
    for (const k of keys) {
      const v = Number(body?.[k] ?? body?.error?.[k]);
      if (Number.isFinite(v)) return v;
    }
    return undefined;
  };
  const balance = num('balance');
  const needed = num('needed');
  const retryAfterMs = num('retryAfterMs');
  const minChip = num('minChip');
  return {
    status: res.status,
    code: String(body?.code || body?.error?.code || ''),
    message: String(body?.error?.message || body?.message || ''),
    ...(balance !== undefined ? { balance } : {}),
    ...(needed !== undefined ? { needed } : {}),
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    ...(minChip !== undefined ? { minChip } : {}),
  };
}

export interface PoolConfig {
  minChip: number;
  windowMs: number;
  targets: Array<{ giftType: string; target: number }>;
}

/** The spec's defaults, used only until GET /api/pools/config answers. */
const DEFAULT_CONFIG: PoolConfig = { minChip: 10, windowMs: 60_000, targets: [] };
let configCache: PoolConfig | null = null;
let configInflight: Promise<PoolConfig> | null = null;

/** The pool rules, straight from the server (min chip, window, targets). */
export async function fetchPoolConfig(): Promise<PoolConfig> {
  if (configCache) return configCache;
  if (configInflight) return configInflight;
  configInflight = fetch(`${API_URL}/api/pools/config`)
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => {
      const cfg: PoolConfig = {
        minChip: Number(d?.minChip) > 0 ? Number(d.minChip) : DEFAULT_CONFIG.minChip,
        windowMs: Number(d?.windowMs) > 0 ? Number(d.windowMs) : DEFAULT_CONFIG.windowMs,
        targets: Array.isArray(d?.targets) ? d.targets : [],
      };
      configCache = cfg;
      configInflight = null;
      return cfg;
    })
    .catch(() => {
      configInflight = null;
      return DEFAULT_CONFIG;
    });
  return configInflight;
}

/** The server's target for a pooled gift, or 0 when it hasn't answered yet. */
export function poolTargetFor(config: PoolConfig, giftType: string): number {
  return config.targets.find((t) => t.giftType === giftType)?.target ?? 0;
}

/** Hook form — starts on the spec defaults, settles on the server's answer. */
export function usePoolConfig(): PoolConfig {
  const [config, setConfig] = useState<PoolConfig>(configCache ?? DEFAULT_CONFIG);
  useEffect(() => {
    let alive = true;
    fetchPoolConfig().then((c) => { if (alive) setConfig(c); });
    return () => { alive = false; };
  }, []);
  return config;
}

/** Who opened this pool, as a first name (or null). */
export function openerName(pool: Pool | null): string | null {
  if (!pool?.opener) return null;
  if (typeof pool.opener === 'string') return pool.opener || null;
  const n = pool.opener.displayName || pool.opener.username || '';
  return n ? n.trim().split(/\s+/)[0] : null;
}

/** Milliseconds left on a pool, floored at 0. */
export function poolTimeLeft(pool: Pool | null): number {
  if (!pool) return 0;
  const end = Date.parse(pool.expiresAt);
  if (!Number.isFinite(end)) return 0;
  return Math.max(0, end - Date.now());
}

/** "0:42" — the countdown is always a number, never a color. */
export function formatPoolClock(ms: number): string {
  const total = Math.ceil(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

async function loadActive(streamId: string) {
  const e = entry(streamId);
  if (e.fetched) return;
  e.fetched = true;
  const t = token();
  try {
    const res = await fetch(`${API_URL}/api/pools/active?streamId=${encodeURIComponent(streamId)}`, {
      headers: t ? { Authorization: `Bearer ${t}` } : undefined,
    });
    if (res.status === 404 || res.status === 501) {
      set(streamId, { available: false, pool: null });
      return;
    }
    if (!res.ok) {
      // A 401/500 is not proof the feature is missing — stay quiet but keep
      // the surface hidden until something positive arrives on the socket.
      set(streamId, { available: null });
      e.fetched = false;
      return;
    }
    const body = await res.json().catch(() => null);
    set(streamId, { available: true, pool: normalize(body) });
  } catch {
    set(streamId, { available: null });
    e.fetched = false;
  }
}

function wire(streamId: string) {
  const e = entry(streamId);
  if (e.wired || typeof window === 'undefined') return;
  const t = token();
  const socket = getSocket() ?? (t ? connectSocket(t) : null);
  if (!socket) return;
  e.wired = true;

  const mine = (pool: Pool | null) => !!pool && (!pool.streamId || pool.streamId === streamId);

  socket.on('pool:opened', (payload: any) => {
    const pool = normalize(payload);
    if (!mine(pool)) return;
    set(streamId, { available: true, pool, fired: null, refunded: null });
  });
  socket.on('pool:progress', (payload: any) => {
    const pool = normalize(payload);
    if (!mine(pool)) return;
    set(streamId, { available: true, pool });
  });
  socket.on('pool:fired', (payload: any) => {
    const pool = normalize(payload);
    if (!mine(pool)) return;
    set(streamId, { available: true, pool: null, fired: pool });
  });
  socket.on('pool:refunded', (payload: any) => {
    const pool = normalize(payload);
    if (!mine(pool)) return;
    set(streamId, { available: true, pool: null, refunded: pool });
  });
}

const WRITE_TIMEOUT_MS = 12_000;

/**
 * A POST that can move a pool. It always settles. No answer, a server error or a
 * proxy error can all hide one that went through, so those are UNCONFIRMED and the
 * next try must carry the same attempt id.
 */
async function write(streamId: string, path: string, body: object): Promise<{ ok: true; body: any } | Extract<PoolResult, { ok: false }>> {
  const t = token();
  if (!t) return { ok: false, status: 401, code: 'UNAUTHENTICATED', message: 'Log in first.' };
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), WRITE_TIMEOUT_MS);
  try {
    const res = await fetch(`${API_URL}/api/pools${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t}` },
      body: JSON.stringify(body),
      signal: abort.signal,
    });
    if ((res.status >= 500 && res.status !== 501) || res.status === 408) return { ok: false, status: res.status, code: 'UNCONFIRMED', message: '' };
    if (!res.ok) {
      const err = await readError(res);
      if (err.status === 404 || err.status === 501) set(streamId, { available: false });
      return { ok: false, ...err };
    }
    return { ok: true, body: await res.json().catch(() => null) };
  } catch {
    return { ok: false, status: 0, code: 'UNCONFIRMED', message: '' };
  } finally {
    clearTimeout(timer);
  }
}

/** Show the pool a write answered with. It can be over by now: filled by this chip, or long ago for a repeat. */
function place(streamId: string, pool: Pool | null) {
  if (!pool) return;
  if (pool.status === 'OPEN') set(streamId, { available: true, pool });
  else if (entry(streamId).state.pool?.id === pool.id) set(streamId, { pool: null });
}

/** Open a pool. The opener's entitlements are checked server-side. */
export async function openPool(args: {
  streamId: string;
  giftType: string;
  sendPartial: boolean;
  attemptId: string;
}): Promise<PoolResult> {
  const r = await write(args.streamId, '', args);
  if (!r.ok) return r;
  const pool = normalize(r.body);
  if (!r.body?.duplicate) set(args.streamId, { fired: null, refunded: null });
  place(args.streamId, pool);
  return { ok: true, pool, duplicate: !!r.body?.duplicate };
}

/** Chip into an open pool. Threads leave the balance server-side, once per attempt id. */
export async function chipIn(streamId: string, poolId: string, threads: number, attemptId: string): Promise<PoolResult> {
  const r = await write(streamId, `/${encodeURIComponent(poolId)}/chip`, { threads, attemptId });
  if (!r.ok) return r;
  const pool = normalize(r.body);
  place(streamId, pool);
  const balance = Number(r.body?.balance);
  return {
    ok: true,
    pool,
    ...(Number.isFinite(balance) ? { balance } : {}),
    fired: !!r.body?.fired,
    duplicate: !!r.body?.duplicate,
  };
}

/** Ask the server for this room's pool again, after a write we could not confirm. Undefined: no answer. */
export async function refreshPool(streamId: string): Promise<Pool | null | undefined> {
  entry(streamId).fetched = false;
  await loadActive(streamId);
  return entry(streamId).fetched ? entry(streamId).state.pool : undefined;
}

/** Close a pool early (opener or creator). Everyone is refunded server-side. */
export async function closePool(streamId: string, poolId: string): Promise<PoolResult> {
  const t = token();
  if (!t) return { ok: false, status: 401, code: 'UNAUTHENTICATED', message: 'Log in first.' };
  try {
    const res = await fetch(`${API_URL}/api/pools/${encodeURIComponent(poolId)}/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t}` },
    });
    if (!res.ok) return { ok: false, ...(await readError(res)) };
    const pool = normalize(await res.json().catch(() => null));
    // The server's own `pool:refunded` carries the toast — don't double it.
    set(streamId, { pool: null });
    return { ok: true, pool };
  } catch {
    return { ok: false, status: 0, code: 'OFFLINE', message: 'No connection — nothing changed.' };
  }
}

/** Clear the fired/refunded one-shots once their banner/toast has been shown. */
export function clearPoolMoment(streamId: string, which: 'fired' | 'refunded') {
  set(streamId, { [which]: null } as Partial<PoolState>);
}

/**
 * The live pool for a room. Safe to mount from several components: the fetch
 * and the socket handlers are shared, and the store survives remounts (a fan
 * closing and reopening the gift sheet doesn't re-ask the server).
 */
export function usePool(streamId: string | undefined): PoolState {
  const [state, setState] = useState<PoolState>(() => (streamId ? entry(streamId).state : EMPTY));

  useEffect(() => {
    if (!streamId) { setState(EMPTY); return; }
    const e = entry(streamId);
    e.refs += 1;
    const onUpdate = (s: PoolState) => setState(s);
    e.listeners.add(onUpdate);
    setState(e.state);
    loadActive(streamId);
    wire(streamId);
    // Coming back to the tab after the socket slept: re-read the room once.
    const onFocus = () => { entry(streamId).fetched = false; loadActive(streamId); wire(streamId); };
    window.addEventListener('focus', onFocus);
    return () => {
      e.listeners.delete(onUpdate);
      e.refs = Math.max(0, e.refs - 1);
      window.removeEventListener('focus', onFocus);
    };
  }, [streamId]);

  return state;
}
