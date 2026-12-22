import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LANDED_MAX } from '@/lib/touch/constants';
import { clamp, stepBalls, type Ball } from '@/lib/touch/physics';
import { run } from '@/lib/touch/frameLoop';
import { useTouchDrag } from '@/lib/touch/useTouchDrag';
import { useReducedMotionSafe } from '@/lib/touch/useReducedMotionSafe';
import { getGift } from '@/lib/liveEffects/catalog';

export interface LandedGift { id: string; giftId: string; senderName: string; quantity?: number; at: number }
export interface LandedGiftsProps {
  /** Only gifts from real gift-received events. */
  items: LandedGift[];
  /** Lift the floor above anything on the picture's edge (45 when faces show). */
  floorInset?: number;
  max?: number;
  /** While a big gift plays. */
  paused?: boolean;
  /** Host screen: look, do not touch. */
  displayOnly?: boolean;
  onInspect?: (g: LandedGift) => void;
}
const px = (g: LandedGift) => (getGift(g.giftId).cost >= 300 ? 48 : 40);

function Piece({ gift, ball, still, onWake, onTap, bind }: {
  gift: LandedGift; ball: () => Ball | undefined; still: boolean; onWake: () => void; onTap: () => void; bind: (el: HTMLElement | null) => void;
}) {
  const from = useRef({ x: 0, y: 0 });
  const box = useRef<HTMLElement | null>(null);
  const drop = (vx = 0, vy = 0) => { const b = ball(); if (b) { b.held = false; b.vx = vx; b.vy = vy; } onWake(); };
  const drag = useTouchDrag({
    disabled: still,
    onStart: () => { const b = ball(); if (b) { from.current = { x: b.x, y: b.y }; b.held = true; b.vx = b.vy = 0; } onWake(); },
    onMove: (i) => {
      const b = ball(), p = box.current?.parentElement;
      if (b && p) { b.x = clamp(from.current.x + i.dx, b.r, p.clientWidth - b.r); b.y = clamp(from.current.y + i.dy, b.r, p.clientHeight - b.r); }
    },
    onEnd: (i) => drop(i.vx, i.vy),
    onCancel: () => { if (ball()?.held) drop(); },
    onTap,
  });
  const set = useCallback((el: HTMLDivElement | null) => { box.current = el; drag.ref(el); bind(el); }, [drag.ref]); // eslint-disable-line react-hooks/exhaustive-deps
  const s = px(gift);
  return (
    <div ref={set} aria-hidden className="absolute left-0 top-0 grid h-12 w-12 select-none place-items-center"
      style={{ touchAction: 'none', pointerEvents: still ? 'none' : 'auto', willChange: 'transform' }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={`/gifts/thumbs/${gift.giftId}.png`} alt="" width={s} height={s} draggable={false} style={{ width: s, height: s, objectFit: 'contain' }} />
      {(gift.quantity ?? 1) > 1 && <b className="absolute -right-1 top-0 rounded-full bg-[#07060E] px-1.5 text-[13px] text-white">x{gift.quantity}</b>}
    </div>
  );
}

/** Lives inside the picture as a sibling of the video. Nothing here is sent anywhere. */
export default function LandedGifts({ items, floorInset = 0, max = LANDED_MAX, paused = false, displayOnly = false, onInspect }: LandedGiftsProps) {
  const reduced = useReducedMotionSafe();
  const limit = Math.min(max, LANDED_MAX);
  const shown = useMemo(() => [...items].sort((a, b) => a.at - b.at).slice(-limit), [items, limit]);
  const root = useRef<HTMLDivElement>(null);
  const balls = useRef(new Map<string, Ball>());
  const els = useRef(new Map<string, HTMLElement>());
  const stop = useRef(() => {});
  const [hidden, setHidden] = useState(false);
  const [note, setNote] = useState('');
  const told = useRef(false);

  const paint = useCallback(() => balls.current.forEach((b, id) => {
    const el = els.current.get(id);
    const spin = el?.firstElementChild as HTMLElement | null;
    if (el) el.style.transform = `translate3d(${b.x - 24}px,${b.y - 24}px,0)`;
    if (spin) spin.style.transform = `rotate(${b.rot}deg)`;
  }), []);
  const wake = useCallback(() => {
    stop.current();
    const el = root.current;
    if (!el || paused) return;
    const w = el.clientWidth, floor = el.clientHeight - floorInset - 4;
    stop.current = run((dt) => { const m = stepBalls([...balls.current.values()], w, floor, dt); paint(); return m; });
  }, [paused, floorInset, paint]);
  const tidy = useCallback(() => {
    const el = root.current;
    if (!el) return;
    stop.current();
    const all = [...balls.current.values()], gap = Math.min(50, (el.clientWidth - 24) / Math.max(1, all.length));
    all.forEach((b, i) => Object.assign(b, { x: 12 + gap * (i + 0.5), y: el.clientHeight - floorInset - 4 - b.r, vx: 0, vy: 0, rot: 0, held: false }));
    paint();
  }, [floorInset, paint]);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const keep = new Set(shown.map((g) => g.id));
    balls.current.forEach((_b, id) => { if (!keep.has(id)) balls.current.delete(id); });
    shown.forEach((g, i) => {
      if (balls.current.has(g.id)) return;
      const r = px(g) / 2;
      // Drop from just above the floor, never from over the face.
      balls.current.set(g.id, { id: g.id, r, x: clamp(30 + ((i * 53) % Math.max(60, el.clientWidth - 60)), r, el.clientWidth - r), y: el.clientHeight - floorInset - r - 70, vx: 0, vy: 0, rot: 0 });
    });
    if (reduced) tidy(); else { paint(); wake(); }
    const ro = new ResizeObserver(() => (reduced ? tidy() : wake()));
    ro.observe(el);
    return () => { ro.disconnect(); stop.current(); };
  }, [shown, floorInset, reduced, hidden, paint, wake, tidy]);

  if (hidden || !shown.length) return null;
  const words = (g: LandedGift) => `${(g.quantity ?? 1) > 1 ? `${g.quantity} ` : ''}${getGift(g.giftId).label} from ${g.senderName}`;
  const still = paused || displayOnly || reduced;
  return (
    <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden" style={{ opacity: paused ? 0 : 1, transition: 'opacity 120ms' }}>
      <div ref={root} className="absolute inset-0">
        {shown.map((g) => (
          <Piece key={g.id} gift={g} still={still} ball={() => balls.current.get(g.id)}
            bind={(el) => { if (el) els.current.set(g.id, el); else els.current.delete(g.id); }}
            onWake={() => { if (!told.current) { told.current = true; setNote('Only you see this move.'); setTimeout(() => setNote(''), 3000); } wake(); }}
            onTap={() => { if (onInspect) onInspect(g); else { setNote(words(g)); setTimeout(() => setNote(''), 2500); } }} />
        ))}
      </div>
      <p className="sr-only">{`${shown.length} ${shown.length === 1 ? 'gift' : 'gifts'}: ${shown.map(words).join(', ')}`}</p>
      {!displayOnly && !paused && (
        <div className="absolute right-3 flex gap-1" style={{ bottom: floorInset + 58 }}>
          {note && <span role="status" className="mr-1 self-center rounded-lg bg-[#07060E] px-2.5 py-1.5 text-[13px] text-white">{note}</span>}
          {!reduced && <button type="button" onClick={tidy} className="pointer-events-auto h-11 rounded-full bg-[#07060E] px-3 text-[13px] font-semibold text-white">Tidy</button>}
          <button type="button" onClick={() => setHidden(true)} className="pointer-events-auto h-11 rounded-full bg-[#07060E] px-3 text-[13px] font-semibold text-white">Hide</button>
        </div>
      )}
    </div>
  );
}
