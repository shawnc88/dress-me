import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { goBack } from '@/lib/back';
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { ChevronLeft } from 'lucide-react';
import { getStoredUser } from '@/utils/authUser';
import { GIFTS_BY_COST, getGift, type GiftDef, type GiftIntensity } from '@/lib/liveEffects/catalog';
import { LiveEffectsEngine } from '@/components/live-effects/LiveEffectsEngine';
import {
  useStageStore,
  playGiftLocally,
  playEntranceLocally,
  playMoneyMomentLocally,
  selectEffectiveCapability,
  selectReduced,
  warmAllGiftModels,
  getAssetSources,
  onManifestChange,
  thumbUrl,
  type GiftPayload,
  type AssetSource,
} from '@/components/live-effects/glb';

/**
 * EFFECTS LAB — the booth.
 *
 * A gift spectacle can only be judged at the size and in the surroundings it
 * ships in, so this page is a 9:16 preview monitor with the REAL
 * LiveEffectsEngine mounted over a stand-in room, and a console of hard-
 * labelled channel strips underneath. Every button calls `playGiftLocally` /
 * `playEntranceLocally` — the exact functions the room's `gift-received`
 * handler calls — so what fires here is what a room plays, not a mock of it.
 *
 * NO SOCKET. The engine is mounted without a `streamId`, which is what keeps
 * its three socket subscriptions dormant. Nothing is lost by that: the socket
 * handlers only unwrap a payload and hand it to the store, and the store is
 * what this page drives.
 *
 * Screenshot contract (used by the headless contact sheet):
 *   /admin/effects?lab=1&play=crown&qty=1&t=1200&freeze=1
 *   play   a gift id, or a set-piece id from SHOTS
 *   qty    quantity (1 / 10 / 99)
 *   t      milliseconds into the choreography
 *   freeze pins every scene clock at `t` so the frame is reproducible
 * Models are warmed before the shot fires, so a capture never races a GLB.
 */

/* ───────────────────────── the stand-in room ───────────────────────── */

const CHAT: { name: string; line: string; tint: string }[] = [
  { name: 'marisol', line: 'the lighting in here is unreal', tint: '#38D6FF' },
  { name: 'dedeleon', line: 'ok who sent the crown 👀', tint: '#F5C044' },
  { name: 'kaiq', line: 'first time catching you live', tint: '#FF4FA3' },
  { name: 'nnamdi.b', line: 'turn it up', tint: '#7C5CFF' },
];

/**
 * The stand-in room. Not a grey box: a takeover can only be judged against a
 * frame that is already carrying a creator, scrims, chat and the gift button,
 * because owning the room means beating all of that at once.
 *
 * The head sits at 38 % of the frame height on purpose — that is HALO.center,
 * so the ring lands where a creator's head actually is.
 */
function StandInRoom() {
  return (
    <div className="absolute inset-0 overflow-hidden" aria-hidden>
      <div
        className="absolute inset-0"
        style={{ background: 'linear-gradient(168deg, #1C1533 0%, #0C0A19 46%, #07060E 100%)' }}
      />
      {/* the room's own two colour pools, same as the live scrims */}
      <div className="absolute -bottom-16 -left-16 h-64 w-64 rounded-full bg-brand-500/[0.14] blur-3xl" />
      <div className="absolute -top-12 -right-14 h-56 w-56 rounded-full bg-accent-blue/[0.12] blur-3xl" />

      {/* portrait silhouette — head centred on 38 % of the frame, key from screen-right */}
      <svg viewBox="0 0 90 160" className="absolute inset-0 h-full w-full" preserveAspectRatio="none">
        <defs>
          <linearGradient id="lab-body" x1="0" y1="0" x2="0.3" y2="1">
            <stop offset="0%" stopColor="#241C40" />
            <stop offset="100%" stopColor="#100D1E" />
          </linearGradient>
        </defs>
        <g fill="url(#lab-body)">
          <path d="M45 76c-14 0-24 7-29 23-4 14-6 34-6.5 61h71c-.5-27-2.5-47-6.5-61-5-16-15-23-29-23z" />
          <rect x="40" y="68" width="10" height="12" rx="5" />
          <ellipse cx="45" cy="60" rx="10.5" ry="12.5" />
        </g>
        {/* rim light from screen-right — the same side as the stage's warm key */}
        <g fill="none" stroke="rgba(255,217,142,0.32)" strokeWidth="0.8" strokeLinecap="round">
          <path d="M54.6 52.5a12.5 12.5 0 0 1-2.2 18" />
          <path d="M58 79c6 4 9.5 12 12 28 1.8 11 2.7 28 3 53" />
        </g>
      </svg>

      {/* legibility scrims — the overlay has to survive these */}
      <div className="absolute inset-x-0 top-0 h-24 bg-gradient-to-b from-ink-950/85 via-ink-950/35 to-transparent" />
      <div className="absolute inset-x-0 bottom-0 h-52 bg-gradient-to-t from-ink-950/95 via-ink-950/45 to-transparent" />

      {/* creator bar */}
      <div className="absolute left-3 top-3 flex items-center gap-2">
        <div className="flex h-8 w-8 items-center justify-center rounded-full bg-ink-800 text-[12px] font-bold text-white ring-2 ring-gold-400/60">
          A
        </div>
        <div className="leading-tight">
          <p className="text-[12px] font-bold text-white">Amira</p>
          <p className="text-[11px] font-semibold text-white/55">1,284 watching</p>
        </div>
        <span className="ml-1 rounded-full bg-live px-1.5 py-0.5 text-[11px] font-extrabold uppercase tracking-[0.08em] text-white">
          Live
        </span>
      </div>

      {/* chat ladder */}
      <div className="absolute bottom-14 left-3 right-12 space-y-1">
        {CHAT.map((c) => (
          <p key={c.name} className="text-[11px] leading-snug text-white/75">
            <span className="font-bold" style={{ color: c.tint }}>
              {c.name}
            </span>{' '}
            {c.line}
          </p>
        ))}
      </div>

      {/* the gift button's footprint — a takeover card must not collide with it */}
      <div className="absolute inset-x-8 bottom-3 flex h-9 items-center justify-center rounded-full border border-gold-400/25 bg-ink-950/60 text-[12px] font-semibold text-gold-300/70">
        Send a gift
      </div>
    </div>
  );
}

/* ───────────────────────── shots ───────────────────────── */

const FANS = [
  { userId: 'f1', displayName: 'Marisol', avatarUrl: null },
  { userId: 'f2', displayName: 'Dede', avatarUrl: null },
  { userId: 'f3', displayName: 'Kai', avatarUrl: null },
  { userId: 'f4', displayName: 'Nnamdi', avatarUrl: null },
];

function payloadFor(gift: GiftDef, quantity: number, extra?: Partial<GiftPayload>): GiftPayload {
  return {
    sender: 'Marisol',
    senderUsername: 'marisol',
    senderAvatar: null,
    giftType: gift.id,
    threads: gift.cost * quantity,
    quantity,
    ...extra,
  };
}

interface Shot {
  label: string;
  note?: string;
  run: (qty: number) => void;
}

/** Set pieces — the combinations that only appear when several systems meet. */
const SHOTS: Record<string, Shot> = {
  combo: {
    label: 'Combo ×7',
    note: 'seven roses, 90 ms apart',
    run: () => {
      const rose = getGift('rose');
      for (let i = 0; i < 7; i++) {
        setTimeout(() => playGiftLocally(payloadFor(rose, 1)), i * 90);
      }
    },
  },
  pool: {
    label: 'Pool · Crown · 4 fans',
    note: 'boosts takeover → pin',
    run: () =>
      playGiftLocally(
        payloadFor(getGift('crown'), 1, {
          sender: 'The Night Shift',
          pool: { id: 'pool-lab', giftType: 'crown', clubName: 'The Night Shift', contributors: FANS },
          poolBoost: true,
        })
      ),
  },
  'entrance-plus': {
    label: 'Plus entrance',
    note: 'gold crown swoop',
    run: () => playEntranceLocally({ name: 'Marisol', plus: true, level: 4, club: true }),
  },
  'entrance-vip': {
    label: 'VIP entrance',
    note: 'violet star',
    run: () => playEntranceLocally({ name: 'Dede', tier: 'VIP', level: 2 }),
  },
  'entrance-inner': {
    label: 'Inner Circle entrance',
    note: 'amber star',
    run: () => playEntranceLocally({ name: 'Nnamdi', tier: 'INNER_CIRCLE', level: 5, club: true }),
  },
  'first-gift': {
    label: 'First gift ever',
    note: 'creator-only moment',
    run: () => playMoneyMomentLocally('first-gift'),
  },
  'first-dollar': {
    label: 'First dollar',
    note: 'creator-only moment',
    run: () => playMoneyMomentLocally('first-dollar'),
  },
};

/** Rung groups, in ladder order, so the console reads as the escalation it is. */
const RUNGS: { rung: GiftIntensity; name: string }[] = [
  { rung: 'float', name: 'Float' },
  { rung: 'burst', name: 'Burst' },
  { rung: 'sweep', name: 'Sweep' },
  { rung: 'takeover', name: 'Takeover' },
  { rung: 'takeover-pin', name: 'Takeover + pin' },
];

const QUANTITIES = [1, 10, 99];

/* ───────────────────────── chrome ───────────────────────── */

function SectionHead({ name, meta }: { name: string; meta: string }) {
  return (
    <div className="mt-6 flex items-baseline justify-between border-t border-gold-400/20 pt-2.5">
      <h2 className="font-display text-[17px] font-extrabold tracking-tight text-gold-300">{name}</h2>
      <span className="font-mono text-[11px] tabular-nums text-white/40">{meta}</span>
    </div>
  );
}

function Chip({
  children,
  onClick,
  active,
  tone = 'gold',
  wide,
}: {
  children: React.ReactNode;
  onClick: () => void;
  active?: boolean;
  tone?: 'gold' | 'ember';
  wide?: boolean;
}) {
  const hue = tone === 'ember' ? '#FF6A3D' : '#F5C044';
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex min-h-[44px] items-center justify-center rounded-xl border px-3 text-[13px] font-bold transition-colors ${
        wide ? 'w-full' : ''
      }`}
      style={{
        borderColor: active ? hue : 'rgba(255,255,255,0.08)',
        background: active ? `${hue}1f` : 'rgba(255,255,255,0.03)',
        color: active ? hue : 'rgba(255,255,255,0.86)',
      }}
    >
      {children}
    </button>
  );
}

/* ───────────────────────── page ───────────────────────── */

export default function EffectsLab() {
  const router = useRouter();
  const [currentUser] = useState(() => getStoredUser());
  const [allowed, setAllowed] = useState(false);
  const [warm, setWarm] = useState(false);
  const [showFps, setShowFps] = useState(false);
  const [fps, setFps] = useState(0);
  const [sources, setSources] = useState<Record<string, AssetSource>>({});
  const [lastShot, setLastShot] = useState<string | null>(null);
  const [canvasSize, setCanvasSize] = useState('');
  const [frameH, setFrameH] = useState(0);
  const firedRef = useRef(false);
  const frameRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);

  const callouts = useStageStore((s) => s.callouts);
  const plays = useStageStore((s) => s.plays);
  const queue = useStageStore((s) => s.queue);
  const entrances = useStageStore((s) => s.entrances);
  const pin = useStageStore((s) => s.pin);
  const freezeAt = useStageStore((s) => s.freezeAt);
  const envState = useStageStore((s) => s.envState);
  const forceLottie = useStageStore((s) => s.forceLottie);
  const forceReduced = useStageStore((s) => s.forceReduced);
  const setFreeze = useStageStore((s) => s.setFreeze);
  const setForceLottie = useStageStore((s) => s.setForceLottie);
  const setForceReduced = useStageStore((s) => s.setForceReduced);
  const clearAll = useStageStore((s) => s.clearAll);
  const replayLast = useStageStore((s) => s.replayLast);
  const capability = useStageStore(selectEffectiveCapability);
  const reduced = useStageStore(selectReduced);

  // ── Guard. Same rule as /admin/users; in development `?lab=1` opens it so a
  // headless screenshot run needs no session.
  useEffect(() => {
    const bypass = process.env.NODE_ENV !== 'production' && router.query.lab === '1';
    if (bypass) {
      setAllowed(true);
      return;
    }
    if (!currentUser) return;
    if (currentUser.role !== 'ADMIN' && currentUser.role !== 'MODERATOR') {
      router.replace('/');
      return;
    }
    setAllowed(true);
  }, [currentUser, router]);

  // ── Warm every model before anything fires, so the first shot is not an
  // empty stage, and keep the resolved-source row live.
  useEffect(() => {
    let alive = true;
    const ids = GIFTS_BY_COST.map((g) => g.id);
    const sync = () => setSources(getAssetSources());
    const off = onManifestChange(sync);
    // The stage itself is code-split and only imported when the first gift
    // lands. Pull it now so a fire is never waiting on a chunk.
    const stage = import('@/components/live-effects/glb/GlbGiftStage').catch(() => null);
    void Promise.all([warmAllGiftModels(ids), stage]).then(() => {
      if (alive) setWarm(true);
      sync();
    });
    return () => {
      alive = false;
      off();
    };
  }, []);

  useEffect(() => () => clearAll(), [clearAll]);

  // Monitor height in real pixels, kept at 9:16 of the measured width.
  // Runs again once the guard lets the page render — before that the shell
  // is not in the DOM and there is nothing to measure.
  useEffect(() => {
    const el = shellRef.current;
    if (!el) return;
    const apply = () => {
      const w = el.clientWidth;
      if (w > 0) setFrameH(Math.round((w * 16) / 9));
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => ro.disconnect();
  }, [allowed]);

  // The stage's real backing store, reported because a canvas that never got
  // sized renders nothing while looking perfectly healthy in the DOM.
  //
  // It also repairs that state. The stage sizes its canvas from a
  // ResizeObserver reading, and an observer callback is only delivered on a
  // frame — so a headless capture, which animates nothing of its own until
  // the stage starts, can deadlock at the canvas's 300×150 default. A resize
  // event makes the measurement happen now.
  useEffect(() => {
    const read = () => {
      const host = frameRef.current;
      const c = host?.querySelector('canvas');
      if (host && c && c.width <= 300 && host.clientWidth > 300) {
        window.dispatchEvent(new Event('resize'));
      }
      // No canvas while nothing plays is correct, not a fault: the stage
      // mounts its WebGL context per gift and tears it down after.
      setCanvasSize(c ? `${c.width}×${c.height}` : host ? 'stage idle' : '');
    };
    read();
    const i = setInterval(read, 120);
    return () => clearInterval(i);
  }, [allowed]);

  // ── FPS, measured not guessed.
  useEffect(() => {
    if (!showFps) return;
    let frames = 0;
    let last = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      frames++;
      if (now - last >= 500) {
        setFps(Math.round((frames * 1000) / (now - last)));
        frames = 0;
        last = now;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [showFps]);

  const fire = useCallback(
    (id: string, qty = 1) => {
      setLastShot(id);
      const shot = SHOTS[id];
      if (shot) {
        shot.run(qty);
        return;
      }
      const gift = GIFTS_BY_COST.find((g) => g.id === id);
      if (gift) playGiftLocally(payloadFor(gift, qty));
    },
    []
  );

  // ── Query auto-fire. Freeze is set FIRST: the store reads it when a play is
  // created to decide whether its teardown timers run at all.
  const { play, qty, t, freeze, reduce, lottie } = router.query;
  useEffect(() => {
    if (!allowed || !warm || firedRef.current || !router.isReady) return;
    const shotId = typeof play === 'string' ? play : null;
    if (!shotId) return;
    firedRef.current = true;
    const ms = typeof t === 'string' ? Number(t) : 0;
    // Rig first, then freeze, then fire: the store reads both when the play is
    // created, to pick the renderer and to decide whether its timers run.
    if (reduce === '1') setForceReduced(true);
    if (lottie === '1') setForceLottie(true);
    if (freeze === '1' && Number.isFinite(ms)) setFreeze(ms);
    fire(shotId, typeof qty === 'string' ? Math.max(1, Number(qty) || 1) : 1);
  }, [allowed, warm, router.isReady, play, qty, t, freeze, reduce, lottie, setFreeze, setForceReduced, setForceLottie, fire]);

  const onAir = useMemo(() => {
    if (plays.length) return plays[plays.length - 1].rung;
    if (callouts.length) return callouts[callouts.length - 1].rung;
    if (entrances.length) return 'entrance';
    return null;
  }, [plays, callouts, entrances]);

  if (!allowed) return null;

  const missing = GIFTS_BY_COST.filter((g) => sources[g.id] === 'placeholder').map((g) => g.id);

  return (
    <>
      <Head>
        <title>Effects Lab — Be With Me</title>
        <meta name="robots" content="noindex" />
      </Head>

      {/* Phone-first: the console stays one phone column wide even on a laptop. */}
      <div className="mx-auto min-h-screen w-full max-w-[430px] bg-surface-dark pb-16">
        {/* ─── header ─── */}
        <header className="border-b border-gold-400/20 px-4 pb-3 pt-4 safe-area-pt">
          <div className="flex items-center gap-2">
            <Link
              href="/admin" onClick={(e) => { e.preventDefault(); goBack('/admin'); }}
              className="-ml-1 inline-flex h-9 w-9 items-center justify-center rounded-full text-white/60"
              aria-label="Back to admin"
            >
              <ChevronLeft className="h-5 w-5" />
            </Link>
            <div className="flex-1">
              <p className="text-[11px] font-semibold uppercase tracking-[0.3em] text-gold-400/70">
                Internal
              </p>
              <h1 className="font-display text-[26px] font-extrabold leading-none tracking-tight text-white">
                Effects Lab
              </h1>
            </div>
          </div>
        </header>

        <main className="px-4">
          {/* ─── the monitor ─── */}
          <div ref={shellRef} className="mx-auto mt-4 w-full max-w-[360px]">
            {/*
              The frame's height is measured and set in pixels rather than left
              to `aspect-ratio` or a percentage pad. The stage sizes its canvas
              from a ResizeObserver reading of this box, and a height that only
              resolves on a later layout pass is read as 0 — after which
              nothing re-measures and the canvas keeps its 300×150 default,
              drawing nothing while looking healthy in the DOM. The engine is
              held back until the height is known for the same reason.
            */}
            <div
              className="relative overflow-hidden rounded-2xl border border-white/10"
              style={{ height: frameH || undefined, paddingTop: frameH ? undefined : '177.78%' }}
            >
              <div ref={frameRef} className="absolute inset-0">
                <StandInRoom />
                {/*
                  The real engine, mounted exactly as /stream/[id] mounts it —
                  minus the streamId, which is what keeps its sockets closed.
                */}
                {frameH > 0 && <LiveEffectsEngine />}
                {!onAir && !pin && (
                  <p className="absolute inset-x-0 top-[62%] text-center text-[12px] font-semibold text-white/40">
                    Nothing on air. Fire a gift below.
                  </p>
                )}
              </div>
              {/* tally rail — the one signature: it lights with what is on air */}
              <span
                className="absolute inset-y-0 left-0 w-[3px] transition-colors duration-200"
                style={{ background: onAir ? '#F5C044' : 'rgba(255,255,255,0.08)' }}
                aria-hidden
              />
            </div>

            {/* ─── readout ─── */}
            <div className="mt-2 font-mono text-[11px] leading-relaxed tabular-nums">
              <p className="flex items-center justify-between gap-2">
                <span className="truncate" style={{ color: onAir ? '#F5C044' : 'rgba(255,255,255,0.4)' }}>
                  {onAir ? `ON AIR ${onAir}` : 'IDLE'}
                  {` ${plays.length}p/${queue.length}q/${callouts.length}c`}
                </span>
                <span className="shrink-0 text-white/40">
                  {capability}
                  {reduced ? ' reduced' : ''}
                  {freezeAt !== null ? ` t=${freezeAt}` : ''}
                  {showFps ? ' ' + fps + 'fps' : ''}
                  {canvasSize ? ' ' + canvasSize : ''}
                  {envState === 'failed' ? ' ' : ''}
                  {envState === 'failed' && <span className="text-brand-500">env failed</span>}
                </span>
              </p>
              {/*
                The proof that the authored artwork is what rendered. Gold = the
                GLB loaded, ember = a placeholder stood in (the failure that
                reads as cheap), cyan = particles by design, dim = not played yet.
              */}
              <p className="mt-0.5 flex flex-wrap gap-x-2 text-white/25">
                <span className="text-white/35">assets</span>
                {GIFTS_BY_COST.map((g) => {
                  const s = sources[g.id];
                  const color =
                    s === 'glb'
                      ? '#F5C044'
                      : s === 'particles'
                        ? '#22E0D6'
                        : s === 'placeholder'
                          ? '#FF6A3D'
                          : 'rgba(255,255,255,0.25)';
                  return (
                    <span key={g.id} style={{ color }}>
                      {g.id}
                    </span>
                  );
                })}
              </p>
              {missing.length > 0 && (
                <p className="text-brand-500">placeholder stood in for {missing.join(', ')}</p>
              )}
              {!warm && <p className="text-white/30">warming models…</p>}
            </div>
          </div>

          {/* ─── rig ─── */}
          <SectionHead name="Rig" meta="forced overrides" />
          <div className="mt-2 grid grid-cols-2 gap-2">
            <Chip tone="ember" active={forceReduced} onClick={() => setForceReduced(!forceReduced)}>
              Reduced motion
            </Chip>
            <Chip tone="ember" active={forceLottie} onClick={() => setForceLottie(!forceLottie)}>
              Lottie fallback
            </Chip>
            <Chip active={showFps} onClick={() => setShowFps((v) => !v)}>
              Show FPS
            </Chip>
            <Chip active={freezeAt !== null} onClick={() => setFreeze(freezeAt === null ? 1200 : null)}>
              {freezeAt === null ? 'Freeze at 1200 ms' : 'Unfreeze'}
            </Chip>
            <Chip onClick={() => replayLast()}>Replay last</Chip>
            <Chip onClick={() => clearAll()}>Clear the room</Chip>
          </div>

          {/* ─── the ladder ─── */}
          {RUNGS.map(({ rung, name }) => {
            const gifts = GIFTS_BY_COST.filter((g) => g.intensity === rung);
            if (!gifts.length) return null;
            const costs = gifts.map((g) => g.cost);
            const meta =
              costs.length > 1
                ? `${Math.min(...costs)}–${Math.max(...costs)} threads`
                : `${costs[0]} thread${costs[0] === 1 ? '' : 's'}`;
            return (
              <section key={rung}>
                <SectionHead name={name} meta={meta} />
                <div className="mt-2 space-y-2">
                  {gifts.map((gift) => (
                    <div key={gift.id} className="flex items-center gap-2">
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <GiftThumb gift={gift} />
                        <span className="truncate">
                          <span className="block text-[14px] font-bold leading-tight text-white">
                            {gift.label}
                          </span>
                          <span className="block font-mono text-[11px] tabular-nums text-white/40">
                            {gift.cost}
                          </span>
                        </span>
                      </div>
                      <div className="flex shrink-0 gap-1.5">
                        {QUANTITIES.map((q) => (
                          <Chip
                            key={q}
                            active={lastShot === gift.id}
                            onClick={() => fire(gift.id, q)}
                          >
                            <span className="font-mono tabular-nums">×{q}</span>
                          </Chip>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            );
          })}

          {/* ─── set pieces ─── */}
          <SectionHead name="Set pieces" meta="several systems at once" />
          <div className="mt-2 grid grid-cols-2 gap-2">
            {Object.entries(SHOTS).map(([id, shot]) => (
              <button
                key={id}
                type="button"
                onClick={() => fire(id)}
                className="min-h-[56px] rounded-xl border px-3 py-2 text-left transition-colors"
                style={{
                  borderColor: lastShot === id ? '#F5C044' : 'rgba(255,255,255,0.08)',
                  background: lastShot === id ? 'rgba(245,192,68,0.12)' : 'rgba(255,255,255,0.03)',
                }}
              >
                <span className="block text-[13px] font-bold leading-tight text-white">
                  {shot.label}
                </span>
                {shot.note && (
                  <span className="mt-0.5 block text-[11px] leading-tight text-white/45">
                    {shot.note}
                  </span>
                )}
              </button>
            ))}
          </div>
        </main>
      </div>
    </>
  );
}

/** The panel's own tile art, so a broken thumb shows up here too. */
function GiftThumb({ gift }: { gift: GiftDef }) {
  const [failed, setFailed] = useState(false);
  const src = failed ? null : thumbUrl(gift.id);
  if (!src) {
    return (
      <span className="w-8 shrink-0 text-center text-[20px] leading-none" aria-hidden>
        {gift.emoji}
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      width={32}
      height={32}
      className="h-8 w-8 shrink-0 object-contain"
      onError={() => setFailed(true)}
    />
  );
}
