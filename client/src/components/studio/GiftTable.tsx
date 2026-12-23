import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GiftArt } from '@/components/gift/GiftArt';
import { PrizeInspector } from '@/components/touch';
import { currencyAmount } from '@/lib/currency';
import { GIFTS_BY_COST, getGift } from '@/lib/liveEffects/catalog';
import { creatorUsd } from '@/lib/money';
import { artOf, countWords, isKnownGift, piecesFor, radiusOf, roomFor, total, type GiftCount } from '@/lib/studio/pieces';
import { TABLE_HIT, V_MAX } from '@/lib/touch/constants';
import { run } from '@/lib/touch/frameLoop';
import { clamp, rouse, stepBalls, type Ball } from '@/lib/touch/physics';
import { useReducedMotionSafe } from '@/lib/touch/useReducedMotionSafe';
import { useTouchDrag } from '@/lib/touch/useTouchDrag';
import { haptic } from '@/utils/native';

const BAND = 40; // the table's front edge, in the deep color
const DROP_MS = 420; // all of them have been let go by then
const TIDY_MS = 260;

interface GiftTableProps {
  /** Every kind they were really sent, with its true count. */
  gifts: GiftCount[];
  height?: number;
  /** The gift in the hand, so the surface around the table can take its color. */
  onHold?: (type: string | null) => void;
  /** Something covers the table. */
  paused?: boolean;
  /** "You got", or "In this show". */
  owned?: string;
}
type Body = Ball & { type: string; wait: number };

/* The gifts' own box is a little narrower than the table, so a gift against its side is not cut by the screen. */
/* The box is clipped, not hidden: a hidden one still scrolls when a gift inside takes the focus. */
/**
 * A table with the creator's own gifts on it. Drag one, throw it, pile them up,
 * tap one to turn it. Put it inside an `.on-field` surface. Only the gifts take
 * the finger: anywhere else on the table still scrolls the page.
 */
export default function GiftTable({ gifts, height = 236, onHold, paused = false, owned = 'You got' }: GiftTableProps) {
  const reduced = useReducedMotionSafe();
  const root = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [round, setRound] = useState(0); // a new round drops everything again
  const [tidied, setTidied] = useState(false);
  const [look, setLook] = useState<string | null>(null);
  const bodies = useRef(new Map<string, Body>());
  const els = useRef(new Map<string, HTMLElement>());
  const stop = useRef(() => {});
  const floor = height - BAND + 12; // they stand a little into the front edge, not on a line

  const pieces = useMemo(() => {
    if (!width) return [];
    return piecesFor(gifts, roomFor(width, height)).flatMap((p) => Array.from({ length: p.n }, (_, i) => ({ id: `${round}:${p.type}:${i}`, type: p.type, first: i === 0 })));
  }, [gifts, width, height, round]);
  const all = total(gifts);

  const paint = useCallback(() => bodies.current.forEach((b, id) => {
    const el = els.current.get(id);
    if (!el) return;
    el.style.transform = `translate3d(${b.x - TABLE_HIT / 2}px,${b.y - TABLE_HIT / 2}px,0)`;
    el.style.opacity = b.wait > 0 ? '0' : '1';
    el.style.zIndex = b.held ? '3' : '1';
    (el.firstElementChild as HTMLElement).style.transform = `rotate(${b.rot}deg) scale(${b.held ? 1.12 : 1})`;
  }), []);

  const wake = useCallback(() => {
    stop.current();
    const el = root.current;
    if (!el) return;
    const w = el.clientWidth, list = [...bodies.current.values()];
    rouse(list);
    stop.current = run((dt) => {
      let waiting = false;
      for (const b of list) if (b.wait > 0) { b.wait -= dt; waiting ||= b.wait > 0; }
      const moving = stepBalls(list.filter((b) => b.wait <= 0), w, floor, dt);
      paint();
      return moving || waiting;
    });
  }, [floor, paint]);

  /** In rows by kind, from the front edge back. */
  const tidy = useCallback((glide: boolean) => {
    const el = root.current;
    if (!el) return;
    stop.current();
    const list = [...bodies.current.values()];
    const across = Math.max(1, Math.floor((el.clientWidth - 16) / 54)), rows = Math.ceil(list.length / across);
    const up = Math.min(58, (floor - 60) / Math.max(1, rows - 1));
    const to = list.map((b, i) => {
      const row = Math.floor(i / across), n = Math.min(across, list.length - row * across);
      return { b, x0: b.x, y0: b.y, r0: b.rot % 360, x: el.clientWidth / 2 + (i % across - (n - 1) / 2) * 54, y: floor - 28 - row * up };
    });
    let t = glide ? 0 : TIDY_MS;
    const place = () => {
      const k = 1 - (1 - Math.min(1, t / TIDY_MS)) ** 3;
      to.forEach(({ b, x0, y0, r0, x, y }) => Object.assign(b, { x: x0 + (x - x0) * k, y: y0 + (y - y0) * k, rot: r0 * (1 - k), vx: 0, vy: 0, held: false, wait: 0 }));
      paint();
    };
    place();
    if (glide) stop.current = run((dt) => { t += dt; place(); return t < TIDY_MS; });
    setTidied(true);
  }, [floor, paint]);
  const isTidy = useRef(false);
  isTidy.current = tidied;

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    if (!width) return;
    const keep = new Set(pieces.map((p) => p.id));
    bodies.current.forEach((_b, id) => { if (!keep.has(id)) bodies.current.delete(id); });
    const fresh = pieces.filter((p) => !bodies.current.has(p.id));
    fresh.forEach((p, i) => {
      const r = radiusOf(p.type);
      bodies.current.set(p.id, {
        id: p.id, type: p.type, r, y: r, vx: 0, vy: 0.1, wait: (i / Math.max(1, fresh.length)) * DROP_MS,
        // Spread by the golden ratio, so no two fall in the same place in a row.
        x: r + ((i * 0.618 + 0.3) % 1) * (width - 2 * r), rot: ((i * 47) % 60) - 30,
      });
    });
    // Same order as the pieces, so a tidy row is by kind.
    bodies.current = new Map(pieces.map((p) => [p.id, bodies.current.get(p.id)!]));
    if (reduced || (isTidy.current && !fresh.length)) tidy(false); else { setTidied(false); paint(); wake(); }
    return () => stop.current();
  }, [pieces, width, reduced, tidy, paint, wake]);
  useEffect(() => { if (paused || look) stop.current(); else if (!reduced && !isTidy.current && bodies.current.size) wake(); }, [paused, look, reduced, wake]);

  const lift = (b: Body | undefined) => { if (!b) return; b.held = true; b.wait = 0; b.vx = b.vy = 0; setTidied(false); onHold?.(b.type); haptic('light'); wake(); };
  const drop = (b: Body | undefined, vx = 0, vy = 0) => { onHold?.(null); if (!b) return; b.held = false; b.vx = clamp(vx, -V_MAX, V_MAX); b.vy = clamp(vy, -V_MAX, V_MAX); wake(); };
  const seen = gifts.find((g) => g.type === look);

  return (
    <div className="relative overflow-clip rounded-b-[28px]" style={{ height }}>
      <div aria-hidden className="absolute inset-x-0 bottom-0 bg-hue-deep transition-colors duration-200" style={{ height: BAND }} />
      <div ref={root} role="group" aria-label="Your gifts. Pick one to look at it." className="absolute inset-x-2.5 inset-y-0">
        {pieces.map((p) => (
          <Piece key={p.id} type={p.type} first={p.first} still={reduced} body={() => bodies.current.get(p.id)}
            bind={(el) => { if (el) els.current.set(p.id, el); else els.current.delete(p.id); }}
            onLift={lift} onDrop={drop} onTap={() => setLook(p.type)} />
        ))}
      </div>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-[2] flex items-end justify-between pl-5 pr-2 text-label" style={{ height: 44 }}>
        <p className="pb-2.5 text-white/80">{all > pieces.length && pieces.length > 0 ? `${pieces.length} of ${all.toLocaleString('en-US')} on the table` : ''}</p>
        {!reduced && pieces.length > 1 && (
          <button type="button" onClick={() => (tidied ? setRound((n) => n + 1) : tidy(true))}
            className="pointer-events-auto flex h-11 items-end rounded-full px-3 pb-2.5 text-white active:opacity-60">
            {tidied ? 'Drop them again' : 'Tidy'}
          </button>
        )}
      </div>
      {look && seen && (
        <PrizeInspector open item={{ kind: 'gift', giftId: look }} onClose={() => setLook(null)} facts={[
          { label: owned, value: countWords(look, seen.count) },
          { label: 'Together', value: currencyAmount(seen.threads) },
          { label: 'To you', value: creatorUsd(seen.threads) },
        ]} />
      )}
    </div>
  );
}

function Piece({ type, first, still, body, bind, onLift, onDrop, onTap }: {
  type: string; first: boolean; still: boolean; body: () => Body | undefined; bind: (el: HTMLElement | null) => void;
  onLift: (b?: Body) => void; onDrop: (b?: Body, vx?: number, vy?: number) => void; onTap: () => void;
}) {
  const box = useRef<HTMLElement | null>(null);
  const from = useRef({ x: 0, y: 0 });
  const drag = useTouchDrag({
    accept: () => !still,
    onStart: () => { const b = body(); if (b) from.current = { x: b.x, y: b.y }; onLift(b); },
    onMove: (i) => {
      const b = body(), room = box.current?.parentElement;
      if (b && room) { b.x = clamp(from.current.x + i.dx, b.r, room.clientWidth - b.r); b.y = clamp(from.current.y + i.dy, b.r, room.clientHeight - b.r); }
    },
    onEnd: (i) => onDrop(body(), i.vx, i.vy),
    onCancel: () => { if (body()?.held) onDrop(body()); },
    onTap,
  });
  const set = useCallback((el: HTMLDivElement | null) => { box.current = el; drag.ref(el); bind(el); }, [drag.ref]); // eslint-disable-line react-hooks/exhaustive-deps
  const known = isKnownGift(type);
  const s = artOf(type);
  // One of each kind can be reached with the keyboard: Enter looks at it, an arrow throws it.
  const keys = first ? {
    role: 'button', tabIndex: 0, 'aria-label': `Look at the ${getGift(type).label}`,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') onTap();
      else if (e.key.startsWith('Arrow') && !still) onDrop(body(), e.key === 'ArrowLeft' ? -0.6 : e.key === 'ArrowRight' ? 0.6 : 0, e.key === 'ArrowDown' ? 0.2 : -0.7);
      else return;
      e.preventDefault();
    },
  } : { 'aria-hidden': true };
  return (
    <div ref={set} {...keys} data-testid="table-gift" className="absolute left-0 top-0 cursor-grab select-none rounded-full"
      style={{ width: TABLE_HIT, height: TABLE_HIT, touchAction: still ? 'manipulation' : 'none', willChange: 'transform', opacity: 0, WebkitTouchCallout: 'none' }}>
      <span className="absolute block" style={{ left: (TABLE_HIT - s) / 2, top: (TABLE_HIT - s) / 2, width: s, height: s }}><GiftArt id={known ? type : 'unknown'} size={s} className="!block max-w-none" /></span>
    </div>
  );
}

/** Nothing sent yet: the eight gifts as empty places. */
export function EmptyTable({ height = 236 }: { height?: number }) {
  return (
    <div className="relative overflow-clip rounded-b-[28px]" style={{ height }}>
      <div aria-hidden className="absolute inset-x-0 bottom-0 bg-hue-deep" style={{ height: BAND }} />
      <div aria-hidden className="absolute inset-x-4 top-0 grid grid-cols-4 justify-items-center gap-y-0">
        {GIFTS_BY_COST.map((g) => {
          const mask = `url(/gifts/thumbs/${g.id}.png) center / contain no-repeat`;
          return <span key={g.id} className="bg-hue-deep" style={{ width: height < 200 ? 50 : 76, height: height < 200 ? 50 : 76, WebkitMask: mask, mask }} />;
        })}
      </div>
      <p className="t-h2 absolute inset-x-5" style={{ bottom: BAND + 6 }}>Your first gift lands here</p>
    </div>
  );
}
