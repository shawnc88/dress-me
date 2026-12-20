/**
 * Stage store — the ONE queue every gift and entrance goes through.
 *
 * The socket path (GiftAnimationOverlay → `gift-received`) and the Effects
 * Lab (/admin/effects) both call `playGiftLocally(payload)`, so what Shawn
 * sees on his phone in the lab is byte-for-byte what a room plays.
 *
 * Owns: capability (glb / lottie), the concurrency cap (1 takeover + 2 lesser
 * scenes, the rest queue — ported from the old useGiftAnimation per-tier caps),
 * combos (3 s window per gift), quantity → rain, pool boost, the diamond pin,
 * reduced-motion "static" plays, and the 2D callout list the overlay renders.
 *
 * No three.js here on purpose: this file ships in the stream page bundle; the
 * Canvas and scenes load lazily the first time a GLB gift actually plays.
 */
import { create } from 'zustand';
import { getGift, getTier, type GiftDef, type GiftIntensity, type TierDef } from '@/lib/liveEffects/catalog';
import { playGiftSoundFor } from '@/components/3d/giftSounds';
import { haptic } from '@/utils/native';
import { boostRung, isTakeover, ENTRANCE, PIN, RUNG_TOTAL, STATIC } from './choreography';
import { detectCapability, degradeToLottie, prefersReducedMotion, type StageCapability } from './capability';
import type { Anchor } from './choreography';

/* ───────────────────────── payloads ───────────────────────── */

export interface PoolContributorLite {
  userId?: string;
  displayName?: string;
  username?: string;
  avatarUrl?: string | null;
  threads?: number;
}

/** Mirror of the server's `gift-received` payload (threads.ts / pools.ts). Additive fields optional. */
export interface GiftPayload {
  streamId?: string | null;
  sender: string;
  senderUsername?: string;
  senderAvatar?: string | null;
  avatarUrl?: string | null;
  giftType: string;
  threads: number;
  quantity?: number;
  message?: string | null;
  pool?: {
    id?: string;
    giftType?: string;
    clubName?: string | null;
    contributors?: PoolContributorLite[];
    partial?: boolean;
  } | null;
  poolBoost?: boolean;
  creatorUserId?: string;
  firstGiftForCreator?: boolean;
  firstDollarForCreator?: boolean;
}

export interface EntrancePayload {
  name: string;
  avatarUrl?: string | null;
  tier?: string | null;
  level?: number;
  club?: boolean;
  plus?: boolean;
  isGuest?: boolean;
}

/* ───────────────────────── plays ───────────────────────── */

export type RainSize = 0 | 10 | 99;

export interface GiftPlay {
  key: number;
  gift: GiftDef;
  /** Effective rung after a pool boost. */
  rung: GiftIntensity;
  quantity: number;
  combo: number;
  rain: RainSize;
  sender: { name: string; avatarUrl: string | null };
  pool: { clubName: string | null; contributors: PoolContributorLite[] } | null;
  poolBoost: boolean;
  startedAt: number;
  total: number;
  /** 'static' = prefers-reduced-motion: one resting frame, 600 ms fade. */
  mode: 'full' | 'static';
}

export type EntranceKind = 'plus' | 'VIP' | 'INNER_CIRCLE';

export interface EntrancePlay {
  key: number;
  kind: EntranceKind;
  tint: string;
  startedAt: number;
  total: number;
  mode: 'full' | 'static';
}

/** The pill EntranceLayer renders (2D). */
export interface Entrance2D {
  key: number;
  name: string;
  avatarUrl: string | null;
  tier: TierDef | null;
  level: number;
  club: boolean;
  plus: boolean;
  ttl: number;
}

/** What the overlay's 2D layer draws for every gift regardless of renderer. */
export interface Callout {
  key: number;
  gift: GiftDef;
  rung: GiftIntensity;
  senderName: string;
  threads: number;
  quantity: number;
  pool: { clubName: string | null; fans: number } | null;
  startedAt: number;
  ttl: number;
}

export interface LottiePlay {
  id: number;
  giftId: string;
}

export interface Pin {
  key: number;
  senderName: string;
  giftId: string;
  label: string;
  until: number;
}

export interface PinAnchor extends Anchor {
  /** Slot size as a fraction of the stage width. */
  sizeFrac: number;
}

export type MoneyMomentKind = 'first-gift' | 'first-dollar';

/** Whether the stage's PMREM environment generated. Metals need it to exist. */
export type EnvState = 'pending' | 'ok' | 'failed';

/* ───────────────────────── constants ───────────────────────── */

const MAX_TAKEOVER = 1;
const MAX_LESSER = 2;
const MAX_QUEUE = 6;
const COMBO_WINDOW_MS = 3000;
const PIN_MS = PIN.duration;

/** 2D callout TTL per rung (how long the chip/pill/card stays). */
const CALLOUT_TTL: Record<GiftIntensity, number> = {
  float: 2600,
  burst: 2600,
  sweep: 1800,
  takeover: 2900,
  'takeover-pin': 3000,
};

/**
 * Ladder → haptic weight. Escalation has to be FELT, not just seen, and it
 * belongs here rather than in the socket handler: every entry point into the
 * spectacle (the room's `gift-received`, the Effects Lab, a replay) goes
 * through `playGift`, so one gift can only ever produce one buzz.
 */
const INTENSITY_HAPTIC: Record<GiftIntensity, 'light' | 'medium' | 'heavy' | null> = {
  float: null,
  burst: 'light',
  sweep: 'medium',
  takeover: 'heavy',
  'takeover-pin': 'heavy',
};

const ENTRANCE_TINT: Record<EntranceKind, string> = {
  plus: '#F5C044',
  VIP: '#7C5CFF',
  INNER_CIRCLE: '#FFB020',
};

/* ───────────────────────── store ───────────────────────── */

interface StageState {
  capability: StageCapability | null;
  forceLottie: boolean;
  forceReduced: boolean;
  /** Lab: freeze every scene at this many ms into its timeline. */
  freezeAt: number | null;
  envState: EnvState;

  plays: GiftPlay[];
  queue: GiftPlay[];
  lottiePlays: LottiePlay[];
  callouts: Callout[];
  entrances3d: EntrancePlay[];
  entranceQueue: EntrancePlay[];
  entrances: Entrance2D[];
  pin: Pin | null;
  pinAnchor: PinAnchor | null;
  latestSender: { username: string; avatarUrl?: string } | null;
  latestCombo: { type: string; count: number } | null;
  moneyMoment: { kind: MoneyMomentKind; key: number } | null;
  lastPayload: GiftPayload | null;

  playGift: (payload: GiftPayload) => void;
  playEntrance: (payload: EntrancePayload) => number;
  playMoneyMoment: (kind: MoneyMomentKind) => void;
  endPlay: (key: number) => void;
  endEntrance3d: (key: number) => void;
  removeLottie: (id: number) => void;
  setPinAnchor: (a: PinAnchor | null) => void;
  setForceLottie: (v: boolean) => void;
  setForceReduced: (v: boolean) => void;
  setFreeze: (ms: number | null) => void;
  setEnvState: (v: EnvState) => void;
  contextLost: () => void;
  replayLast: () => void;
  clearAll: () => void;
}

let counter = 0;
const combos = new Map<string, { count: number; expiresAt: number }>();
const timers = new Set<ReturnType<typeof setTimeout>>();

function later(fn: () => void, ms: number, frozen: boolean) {
  if (frozen) return;
  const t = setTimeout(() => {
    timers.delete(t);
    fn();
  }, ms);
  timers.add(t);
}

function now() {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function effectiveCapability(s: Pick<StageState, 'capability' | 'forceLottie'>): StageCapability {
  if (s.forceLottie) return 'lottie';
  return s.capability ?? (typeof window === 'undefined' ? 'lottie' : detectCapability());
}

function reduced(s: Pick<StageState, 'forceReduced'>): boolean {
  return s.forceReduced || prefersReducedMotion();
}

function rainFor(quantity: number, combo: number): RainSize {
  if (quantity >= 99) return 99;
  if (quantity >= 10) return 10;
  if (combo >= 5) return 10;
  return 0;
}

function fits(plays: GiftPlay[], candidate: GiftPlay): boolean {
  const takeovers = plays.filter((p) => isTakeover(p.rung)).length;
  const lesser = plays.length - takeovers;
  return isTakeover(candidate.rung) ? takeovers < MAX_TAKEOVER : lesser < MAX_LESSER;
}

export const useStageStore = create<StageState>((set, get) => ({
  capability: null,
  forceLottie: false,
  forceReduced: false,
  freezeAt: null,
  envState: 'pending',

  plays: [],
  queue: [],
  lottiePlays: [],
  callouts: [],
  entrances3d: [],
  entranceQueue: [],
  entrances: [],
  pin: null,
  pinAnchor: null,
  latestSender: null,
  latestCombo: null,
  moneyMoment: null,
  lastPayload: null,

  playGift(payload) {
    const s = get();
    if (s.capability === null && typeof window !== 'undefined') set({ capability: detectCapability() });
    const state = get();
    const gift = getGift(payload.giftType);
    const quantity = Math.max(1, Number(payload.quantity) || 1);
    const t0 = now();
    const frozen = state.freezeAt !== null;

    // ── Combo (3 s window per gift) — the HUD badge + the ≥5 rain trigger.
    for (const [k, c] of combos) if (c.expiresAt <= t0) combos.delete(k);
    const prev = combos.get(gift.id);
    const combo = prev && prev.expiresAt > t0 ? prev.count + 1 : 1;
    combos.set(gift.id, { count: combo, expiresAt: t0 + COMBO_WINDOW_MS });

    const poolBoost = !!payload.pool && !!payload.poolBoost;
    const rung = poolBoost ? boostRung(gift.intensity) : gift.intensity;
    const sender = { name: payload.sender || 'Someone', avatarUrl: payload.senderAvatar ?? payload.avatarUrl ?? null };
    const pool = payload.pool
      ? { clubName: payload.pool.clubName ?? null, contributors: (payload.pool.contributors || []).slice(0, 3) }
      : null;

    // Fires for every renderer, reduced motion included: reduce-motion governs
    // what moves on screen, not whether the phone acknowledges a 1000-thread gift.
    const weight = INTENSITY_HAPTIC[rung];
    if (weight) haptic(weight);

    const key = ++counter;
    const callout: Callout = {
      key,
      gift,
      rung,
      senderName: sender.name,
      threads: payload.threads,
      quantity,
      pool: pool ? { clubName: pool.clubName, fans: payload.pool?.contributors?.length || 0 } : null,
      startedAt: t0,
      ttl: CALLOUT_TTL[rung],
    };

    const patch: Partial<StageState> = {
      callouts: [...state.callouts.slice(-7), callout],
      latestSender: { username: sender.name, avatarUrl: sender.avatarUrl ?? undefined },
      latestCombo: combo >= 2 ? { type: gift.id, count: combo } : state.latestCombo?.type === gift.id ? null : state.latestCombo,
      lastPayload: payload,
    };
    later(() => set((cur) => ({ callouts: cur.callouts.filter((c) => c.key !== key) })), callout.ttl, frozen);
    later(() => set((cur) => ({ latestSender: cur.latestSender?.username === sender.name ? null : cur.latestSender })), Math.max(callout.ttl, 3000), frozen);
    later(() => set((cur) => ({ latestCombo: cur.latestCombo?.type === gift.id && cur.latestCombo.count === combo ? null : cur.latestCombo })), COMBO_WINDOW_MS, frozen);

    // ── Diamond (or a boosted Crown): 10 s pinned banner the whole room sees.
    if (rung === 'takeover-pin') {
      const pin: Pin = {
        key,
        senderName: sender.name,
        giftId: gift.id,
        label: pool ? `${pool.clubName || 'Club'} pool` : 'Top gift',
        until: t0 + PIN_MS,
      };
      patch.pin = pin;
      later(() => set((cur) => ({ pin: cur.pin?.key === key ? null : cur.pin })), PIN_MS, frozen);
    }

    const capability = effectiveCapability(state);
    const isReduced = reduced(state);

    if (capability === 'lottie') {
      // 2D fallback path — unchanged behaviour: skip under reduced motion.
      if (!isReduced) {
        const id = key;
        patch.lottiePlays = [...state.lottiePlays.slice(-3), { id, giftId: gift.id }];
        later(() => get().removeLottie(id), 2600, frozen);
      }
      set(patch);
      return;
    }

    const play: GiftPlay = {
      key,
      gift,
      rung,
      quantity,
      combo,
      rain: rainFor(quantity, combo),
      sender,
      pool,
      poolBoost,
      startedAt: t0,
      total: isReduced ? STATIC.total : RUNG_TOTAL[rung],
      mode: isReduced ? 'static' : 'full',
    };

    if (fits(state.plays, play)) {
      patch.plays = [...state.plays, play];
      if (play.mode === 'full') void playGiftSoundFor(gift.id, gift.tier);
      later(() => get().endPlay(key), play.total, frozen);
    } else {
      patch.queue = [...state.queue.slice(-(MAX_QUEUE - 1)), play];
    }
    set(patch);
  },

  endPlay(key) {
    const s = get();
    const plays = s.plays.filter((p) => p.key !== key);
    // Pump the queue — oldest first, whatever fits the caps now.
    const queue = [...s.queue];
    const started: GiftPlay[] = [];
    for (let i = 0; i < queue.length; ) {
      const candidate = queue[i];
      if (fits([...plays, ...started], candidate)) {
        queue.splice(i, 1);
        const t0 = now();
        const fresh = { ...candidate, startedAt: t0 };
        started.push(fresh);
        if (fresh.mode === 'full') void playGiftSoundFor(fresh.gift.id, fresh.gift.tier);
        later(() => get().endPlay(fresh.key), fresh.total, s.freezeAt !== null);
      } else {
        i++;
      }
    }
    set({ plays: [...plays, ...started], queue });
    // A takeover leaving also frees the entrance lane.
    if (s.entranceQueue.length && s.entrances3d.length === 0) {
      const [next, ...rest] = s.entranceQueue;
      const fresh = { ...next, startedAt: now() };
      set({ entrances3d: [fresh], entranceQueue: rest });
      later(() => get().endEntrance3d(fresh.key), fresh.total, s.freezeAt !== null);
    }
  },

  playEntrance(payload) {
    const s = get();
    if (s.capability === null && typeof window !== 'undefined') set({ capability: detectCapability() });
    const state = get();
    const frozen = state.freezeAt !== null;
    const rawTier = payload.isGuest ? null : getTier(payload.tier);
    const tier = rawTier && rawTier.entrance ? rawTier : null;
    const plus = !payload.isGuest && !!payload.plus;
    const level = payload.isGuest ? 0 : payload.level || 0;
    const key = ++counter;
    const ttl = tier ? (tier.rank >= 3 ? 5200 : 4200) : plus ? 4200 : level >= 3 ? 4200 : 2600;
    const pill: Entrance2D = {
      key,
      name: payload.isGuest ? 'Someone' : payload.name || 'A member',
      avatarUrl: payload.isGuest ? null : payload.avatarUrl ?? null,
      tier,
      level,
      club: payload.isGuest ? false : !!payload.club,
      plus,
      ttl,
    };
    const patch: Partial<StageState> = { entrances: [...state.entrances.slice(-2), pill] };
    later(() => set((cur) => ({ entrances: cur.entrances.filter((e) => e.key !== key) })), ttl, frozen);

    // 3D flourish: Plus gold; VIP violet; Inner Circle amber; Supporter none.
    const kind: EntranceKind | null = plus ? 'plus' : tier?.id === 'VIP' || tier?.id === 'INNER_CIRCLE' ? tier.id : null;
    if (kind && effectiveCapability(state) === 'glb') {
      const isReduced = reduced(state);
      const play: EntrancePlay = {
        key,
        kind,
        tint: ENTRANCE_TINT[kind],
        startedAt: now(),
        total: isReduced ? STATIC.total : ENTRANCE.total,
        mode: isReduced ? 'static' : 'full',
      };
      const takeoverActive = state.plays.some((p) => isTakeover(p.rung));
      if (!takeoverActive && state.entrances3d.length === 0) {
        patch.entrances3d = [play];
        later(() => get().endEntrance3d(key), play.total, frozen);
      } else {
        patch.entranceQueue = [...state.entranceQueue.slice(-2), play];
      }
    }
    set(patch);
    return ttl;
  },

  endEntrance3d(key) {
    const s = get();
    const entrances3d = s.entrances3d.filter((e) => e.key !== key);
    const takeoverActive = s.plays.some((p) => isTakeover(p.rung));
    if (!takeoverActive && entrances3d.length === 0 && s.entranceQueue.length) {
      const [next, ...rest] = s.entranceQueue;
      const fresh = { ...next, startedAt: now() };
      set({ entrances3d: [fresh], entranceQueue: rest });
      later(() => get().endEntrance3d(fresh.key), fresh.total, s.freezeAt !== null);
      return;
    }
    set({ entrances3d });
  },

  playMoneyMoment(kind) {
    const key = ++counter;
    set({ moneyMoment: { kind, key } });
    later(() => set((cur) => (cur.moneyMoment?.key === key ? { moneyMoment: null } : {})), 5000, get().freezeAt !== null);
  },

  removeLottie(id) {
    set((cur) => ({ lottiePlays: cur.lottiePlays.filter((p) => p.id !== id) }));
  },

  setPinAnchor(a) {
    set({ pinAnchor: a });
  },
  setForceLottie(v) {
    set({ forceLottie: v });
  },
  setForceReduced(v) {
    set({ forceReduced: v });
  },
  setFreeze(ms) {
    set({ freezeAt: ms });
  },
  setEnvState(v) {
    set({ envState: v });
  },

  contextLost() {
    degradeToLottie();
    set({ capability: 'lottie', plays: [], queue: [], entrances3d: [], entranceQueue: [], pin: null });
  },

  replayLast() {
    const last = get().lastPayload;
    if (last) get().playGift(last);
  },

  clearAll() {
    timers.forEach((t) => clearTimeout(t));
    timers.clear();
    combos.clear();
    set({
      plays: [],
      queue: [],
      lottiePlays: [],
      callouts: [],
      entrances3d: [],
      entranceQueue: [],
      entrances: [],
      pin: null,
      latestSender: null,
      latestCombo: null,
      moneyMoment: null,
    });
  },
}));

/* ───────────────────────── public helpers ───────────────────────── */

/** Play a gift exactly as the socket path would. Used by the room AND the lab. */
export function playGiftLocally(payload: GiftPayload) {
  useStageStore.getState().playGift(payload);
}

export function playEntranceLocally(payload: EntrancePayload) {
  return useStageStore.getState().playEntrance(payload);
}

export function playMoneyMomentLocally(kind: MoneyMomentKind) {
  useStageStore.getState().playMoneyMoment(kind);
}

/** True while anything needs the Canvas — gifts, a 3D entrance, or the pin's mini diamond. */
export function selectStageActive(s: StageState): boolean {
  return s.plays.length > 0 || s.entrances3d.length > 0 || s.pin !== null;
}

export function selectEffectiveCapability(s: StageState): StageCapability {
  return effectiveCapability(s);
}

export function selectReduced(s: StageState): boolean {
  return reduced(s);
}
