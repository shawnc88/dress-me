import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { detectCapability } from '@/components/live-effects/glb/capability';
import { getGift } from '@/lib/liveEffects/catalog';
import { Counts, Director, type Act, type Row, type ShowGift } from '@/lib/spectacle/director';
import { lookOf, more } from '@/lib/spectacle/looks';
import { paint, Quality, type Scene } from '@/lib/spectacle/paint';
import { clearLift, heroPos, makeBox, meets, planHero, type Box, type Plan, type Rect } from '@/lib/spectacle/path';
import { onTaps } from '@/lib/spectacle/replay';
import { River } from '@/lib/spectacle/river';
import { freeSprites } from '@/lib/spectacle/fx/sprites';
import { run } from '@/lib/touch/frameLoop';
import { useReducedMotionSafe } from '@/lib/touch/useReducedMotionSafe';
import { haptic } from '@/utils/native';
import { GiftBanner } from './GiftBanner';
import { GiftHero, type HeroHandle } from './GiftHero';
import { SenderCounts } from './SenderCounts';

export interface ShowHandle { push: (g: ShowGift) => void; clear: () => void }
export interface GiftShowProps {
  /** "Theo", or "you" on the host's own screen. */
  host: string;
  /** There is a free strip under the picture for the banner. */
  strip?: boolean;
  /** Faces stand on the picture's edge. */
  faces?: boolean;
  /** Where a giver stands, px from the left. */
  originFor?: (who: string) => number;
  /** A gift worth 300 or more is showing. */
  onActive?: (active: boolean) => void;
  /** Full screen, no room around it: a replay, or the thank-you. `stay`: the gift does not leave. */
  solo?: { size: number; y: number; stay: boolean; banner: boolean };
  /** px at the top to stay out of. Left out: the room's own header, under the notch. */
  head?: number;
  /** For the test page. */
  onFrame?: (ms: number, level: number) => void;
}
/** Longer away than this and a celebration is old news; the chat has it. */
export const AWAY = 60_000;
interface View { acts: (Pick<Act, 'key' | 'gift' | 'count' | 'big'> & { size: number; landed: boolean })[]; banner: Act | null }

/**
 * Every gift's arrival, drawn over the picture. Props and `push` only: it never listens, sends, buys or makes a sound.
 * Its parent must be positioned with its top left at the picture's, and carry the Stage's height variables.
 */
export const GiftShow = forwardRef<ShowHandle, GiftShowProps>(function GiftShow({ host, strip = false, faces = false, originFor, onActive, solo, head, onFrame }, ref) {
  const still = useReducedMotionSafe();
  const root = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), edge = useRef<HTMLDivElement>(null), notch = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ acts: [], banner: null });
  const [rows, setRows] = useState<{ rows: Row[]; extra: number }>({ rows: [], extra: 0 });
  const [size, setSize] = useState({ W: 390, E: 528, right: 0 });
  const [quality] = useState(() => new Quality());
  const p = useRef({ originFor, onActive, solo, head, still, strip, onFrame }); p.current = { originFor, onActive, solo, head, still, strip, onFrame };
  const g = useRef({ now: 1000, last: 0, E: 0, from: 0, to: 0, moved: 0, box: null as Box | null, director: new Director(), parked: { at: 0, gifts: [] as ShowGift[] }, counts: new Counts(), river: new River(), plans: new Map<number, Plan>(), heroes: new Map<number, HeroHandle>(), landed: new Set<number>(), walls: [] as Rect[], walled: 0, stop: () => {}, off: undefined as ReturnType<typeof setTimeout> | undefined, big: false, dirty: true });

  const measure = useCallback(() => {
    const s = g.current, el = root.current;
    if (!el) return null;
    const W = el.clientWidth || 390, E = p.current.solo ? el.clientHeight : edge.current?.offsetHeight || 500;
    if (E !== s.to) { s.from = s.E || E; s.to = E; s.moved = s.now; if (!s.E) s.E = E; }
    s.box = makeBox(W, s.E, notch.current?.offsetHeight ?? 0, !!p.current.solo, p.current.head);
    return s.box;
  }, []);
  /** Boxes of everything in the room that can be pressed, from the picture's top left. */
  const look = useCallback(() => {
    const s = g.current, el = root.current, room = el?.closest('section');
    s.walled = s.now;
    if (!el || !room || p.current.solo) { s.walls = []; return; }
    const o = el.getBoundingClientRect();
    s.walls = [];
    room.querySelectorAll<HTMLElement>('button,a[href],input,textarea,[role="alert"]').forEach((b) => {
      if (el.contains(b)) return;
      const r = b.getBoundingClientRect();
      if (r.width && r.height) s.walls.push({ left: r.left - o.left, right: r.right - o.left, top: r.top - o.top, bottom: r.bottom - o.top });
    });
    const on = s.walls.filter((w) => w.bottom > s.E - 52 && w.top < s.E && w.left > 60);
    const right = on.length ? el.clientWidth - Math.min(...on.map((w) => w.left)) + 8 : 0;
    setSize((v) => (v.W === el.clientWidth && v.E === Math.round(s.to) && v.right === right ? v : { W: el.clientWidth, E: Math.round(s.to), right }));
  }, []);

  const sync = useCallback(() => {
    const s = g.current, cur = s.director.current, b = s.box!;
    for (const a of s.director.acts) {
      if (s.plans.has(a.key)) continue;
      look();
      const so = p.current.solo, l = lookOf(a.gift.type), x = p.current.originFor?.(a.gift.who) ?? 42, id = a.gift.type, grow = more(a.count).size * (id === 'fireworks' && !so ? 0.72 : 1); // the shells are the show
      const kind = so ? (id === 'outfit' ? 'drop' : 'solo') : a.big ? 'big' : id === 'heart' ? 'lead' : id === 'outfit' ? 'drop' : 'small';
      const sill = so || p.current.strip ? 0 : kind === 'big' ? 40 : 8; // the banner is on the picture: stand on it, not behind it
      const o = { x: so ? b.W / 2 : x, up: l.up, raise: sill, grow, stay: !!so?.stay || p.current.still, ...(so ? { at: { x: b.W / 2, y: so.y }, size: so.size } : {}) };
      let plan = planHero(b, kind, o);
      const lift = so ? 0 : clearLift(b, plan.at, plan.size, s.walls);
      if (lift) plan = planHero(b, kind, { ...o, raise: sill + lift });
      else if (lift === null) a.leave = a.start + plan.inMs; // nowhere clear to stop
      s.plans.set(a.key, plan);
      if (l.haptic) haptic(l.haptic);
      if (id !== 'fireworks' && !so) void fetch(`/gifts/models/${id}.glb`, { cache: 'force-cache' }).catch(() => {}); // so a finger finds the model ready
    }
    [...s.plans.keys()].forEach((k) => { if (!s.director.acts.some((a) => a.key === k)) { s.plans.delete(k); s.heroes.delete(k); s.landed.delete(k); } });
    if (s.big !== !!cur?.big) { s.big = !!cur?.big; p.current.onActive?.(s.big); }
    setView({ acts: s.director.acts.map((a) => ({ key: a.key, gift: a.gift, count: a.count, big: a.big, size: s.plans.get(a.key)!.size, landed: s.landed.has(a.key) })), banner: cur && !cur.closed ? { ...cur } : null });
  }, [look]);

  const frame = useCallback((dt: number, at: number) => {
    const s = g.current, c = canvas.current, ctx = c?.getContext('2d');
    const gap = s.last ? at - s.last : 0, t0 = performance.now();
    s.last = at; s.now += dt;
    const k = Math.min(1, (s.now - s.moved) / 260); // the picture grows and shrinks; so does the show
    s.E = s.from + (s.to - s.from) * (1 - (1 - k) ** 3);
    const b = measure();
    if (!c || !ctx || !b) return false;
    const q = quality.level, dpr = Math.min(window.devicePixelRatio || 1, q.dpr), w = Math.round(b.W * dpr), h = Math.round(Math.max(b.E, c.offsetHeight) * dpr);
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    c.style.visibility = 'visible';
    if (s.director.tick(s.now)) s.dirty = true;
    if (s.now - s.walled > 250) look();
    const quiet = p.current.still, scenes: Scene[] = [];
    for (const a of s.director.acts) {
      const plan = s.plans.get(a.key), hero = s.heroes.get(a.key);
      if (!plan) { s.dirty = true; continue; }
      if (hero?.held() && !s.director.big.length && a.leave > s.now - 4000) s.director.hold(a.key, dt);
      const t = s.now - a.start, pos = heroPos(plan, quiet ? 4000 : t, a.leave - a.start, a.cut !== null);
      if (quiet || plan.stay) pos.alpha = (quiet ? Math.min(1, t / 120) : pos.alpha) * (p.current.solo?.stay ? 1 : Math.min(1, Math.max(0, (a.end - s.now) / 300)));
      if (!s.landed.has(a.key) && t > plan.inMs) { s.landed.add(a.key); s.dirty = true; }
      const box = { left: pos.x - plan.size * pos.scale / 2, right: pos.x + plan.size * pos.scale / 2, top: pos.y - plan.size * pos.scale / 2, bottom: pos.y + plan.size * pos.scale / 2 };
      hero?.place(pos, !s.walls.some((r) => meets(box, r, 0)));
      scenes.push({ act: a, plan, pos, face: hero?.face() ?? 0, seed: a.key });
    }
    if (s.dirty) { s.dirty = false; sync(); }
    s.river.cap = q.river;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, b.W, h / dpr);
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    paint(ctx, b, scenes, s.river, s.now, q, quiet);
    if (s.counts.tick(s.now)) setRows({ rows: s.counts.rows, extra: s.counts.extra });
    const ms = performance.now() - t0;
    if (quality.frame(gap, ms)) s.dirty = true;
    p.current.onFrame?.(ms, quality.at);
    const busy = s.director.busy || s.river.busy || s.counts.busy;
    if (!busy) { // give the memory back: the canvas soon, the art when nothing has come for a while
      s.last = 0; c.style.visibility = 'hidden';
      clearTimeout(s.off);
      s.off = setTimeout(() => { c.width = 0; s.off = setTimeout(freeSprites, 27_000); }, 3000);
    }
    return busy;
  }, [measure, look, sync, quality]);
  const go = useCallback(() => { const s = g.current; clearTimeout(s.off); s.stop(); s.stop = run(frame); }, [frame]);

  const push = useCallback((gift: ShowGift) => {
    const s = g.current;
    measure();
    const also = s.director.push(gift, s.now);
    if (!also) return;
    s.counts.add(gift, s.now, also.pill);
    if (also.hearts) s.river.paid(also.hearts, s.now);
    if (also.rise) s.river.rise(gift.type, s.now);
    s.dirty = true;
    go();
  }, [go, measure]);
  const clear = useCallback(() => {
    const s = g.current;
    s.stop(); s.director.clear(); s.river.clear(); s.counts.clear(); s.last = 0;
    if (canvas.current) canvas.current.width = 0;
    if (s.box) sync();
    setRows({ rows: [], extra: 0 });
  }, [sync]);
  g.current.director.stay = !!solo?.stay;
  useImperativeHandle(ref, () => ({ push, clear }), [push, clear]);

  const alone = !!solo;
  useEffect(() => (alone ? undefined : onTaps((n) => { const s = g.current; measure(); s.river.tap(n, s.now); go(); })), [alone, go, measure]);
  useEffect(() => {
    const cap = detectCapability(), mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    if (cap !== 'glb' || (mem !== undefined && mem < 4)) quality.at = Math.max(quality.at, 1);
    const s = g.current;
    // Hidden: stop at once and free everything, but keep the big gifts nobody has seen yet. Back within a minute, they play.
    const hide = () => {
      if (document.hidden) { s.parked = { at: Date.now(), gifts: [...s.parked.gifts, ...s.director.park(s.now)] }; clear(); return; }
      const { at, gifts } = s.parked;
      s.parked = { at: 0, gifts: [] };
      if (!gifts.length || (!p.current.solo && Date.now() - at > AWAY)) return;
      measure(); s.director.resume(gifts, s.now); s.dirty = true; go();
    };
    document.addEventListener('visibilitychange', hide);
    return () => { document.removeEventListener('visibilitychange', hide); s.stop(); clearTimeout(s.off); s.director.clear(); s.river.clear(); s.counts.clear(); freeSprites(); if (s.big) p.current.onActive?.(false); s.big = false; };
  }, [clear, quality, measure, go]);
  useEffect(() => {
    if (!edge.current) return;
    const ro = new ResizeObserver(() => { measure(); look(); });
    ro.observe(edge.current);
    return () => ro.disconnect();
  }, [measure, look]);

  const act = view.banner, big = !!act?.big, under = strip && !solo, bh = big ? 68 : 48;
  const close = () => { const a = g.current.director.current; if (a) { a.closed = true; g.current.dirty = true; sync(); } };
  const bw = under ? size.W : size.W - size.right;
  return (
    <div ref={root} data-testid="gift-show" className="pointer-events-none absolute inset-0">
      <div ref={notch} className="absolute left-0 top-0 w-0" style={{ height: 'env(safe-area-inset-top, 0px)' }} />
      <div ref={edge} className="absolute left-0 top-0 w-0" style={{ height: solo ? '100%' : 'var(--stage-h)' }} />
      <canvas ref={canvas} aria-hidden className="absolute left-0 top-0 w-full" style={{ height: solo ? '100%' : 'var(--stage-max, var(--stage-h))' }} />
      {view.acts.map((a) => (
        <GiftHero key={a.key} type={a.gift.type} size={a.size} big={a.big} flying={!a.landed} replay={!!solo}
          model={quality.level.model && !still && (a.big || !!solo)}
          ref={(h) => { if (h) g.current.heroes.set(a.key, h); }} />
      ))}
      {!solo && <SenderCounts rows={rows.rows} extra={rows.extra} bottom={size.E - (faces ? 58 : 14) - (act && !under ? bh : 0)} />}
      {(!solo || solo.banner) && (
        <div className="absolute left-0" style={solo ? { top: solo.y + solo.size * 0.72, left: 16, right: 16 } : { top: under ? size.E : size.E - bh, width: bw }}>
          <AnimatePresence>
            {act && <GiftBanner key={act.key} type={act.gift.type} count={act.count} giver={act.gift.you ? 'You' : act.gift.giver} host={host} names={act.gift.names} big={big} width={solo ? size.W - 32 : bw}
              x={originFor?.(act.gift.who) ?? 42} shape={solo ? 'free' : under ? 'under' : 'on'} still={still} onClose={solo ? undefined : close} />}
          </AnimatePresence>
          <BannerTimer act={act} now={() => g.current.now} onDone={close} />
        </div>
      )}
      {/* Said once for each gift that has the banner, not for every heart. */}
      <p role="status" className="sr-only">{act && act.gift.type !== 'heart' ? `${act.gift.you ? 'You' : act.gift.giver} sent ${host} ${getGift(act.gift.type).label}` : ''}</p>
    </div>
  );
});

/** Takes the banner down a little before the last pieces have gone. */
function BannerTimer({ act, now, onDone }: { act: Act | null; now: () => number; onDone: () => void }) {
  const done = useRef(onDone); done.current = onDone;
  useEffect(() => {
    if (!act) return;
    const t = setTimeout(() => done.current(), Math.max(1500, act.end - 300 - now()));
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [act?.key, act?.count]);
  return null;
}
