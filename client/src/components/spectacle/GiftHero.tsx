import { forwardRef, useImperativeHandle, useRef } from 'react';
import GiftTurntable, { RANK, type TurntableHandle } from '@/components/touch/GiftTurntable';
import { getGift } from '@/lib/liveEffects/catalog';
import type { Pos } from '@/lib/spectacle/path';
import { useTouchDrag } from '@/lib/touch/useTouchDrag';

export interface HeroHandle { place: (p: Pos, touch: boolean) => void; face: () => number; held: () => boolean; spin: (v: number) => void }
const STAR = 'M12 0l1.6 10.4L24 12l-10.4 1.6L12 24l-1.6-10.4L0 12l10.4-1.6z';

/** The gift itself, on its way through. Only a circle on it takes a finger. */
export const GiftHero = forwardRef<HeroHandle, { type: string; size: number; big: boolean; model: boolean; flying: boolean; replay?: boolean }>(function GiftHero({ type, size, big, model, flying, replay }, ref) {
  const box = useRef<HTMLDivElement>(null), circle = useRef<HTMLDivElement>(null), table = useRef<TurntableHandle>(null);
  const held = useRef(false), until = useRef(0);
  const mirror = type === 'spotlight' ? -1 : 1; // the lamp looks along its own beam
  useImperativeHandle(ref, () => ({
    place(p, touch) {
      if (box.current) { box.current.style.transform = `translate3d(${p.x - size / 2}px,${p.y - size / 2}px,0) rotate(${p.turn}deg) scale(${p.scale})`; box.current.style.opacity = String(p.alpha); }
      if (circle.current) circle.current.style.pointerEvents = touch && p.alpha > 0.3 ? 'auto' : 'none';
    },
    face: () => (table.current?.facing() ?? 0) * mirror,
    held: () => held.current || performance.now() < until.current,
    spin: (v) => table.current?.tap(v),
  }), [size, mirror]);
  const drop = () => { held.current = false; until.current = performance.now() + 500; };
  const drag = useTouchDrag({
    accept: () => true,
    onPress: () => { held.current = true; table.current?.grab(); },
    onMove: (i) => table.current?.turn(i.dx * mirror, i.dy),
    onEnd: (i) => { drop(); table.current?.letGo(i.vx * mirror, i.vy); },
    onCancel: () => { drop(); table.current?.letGo(0, 0); },
    onTap: () => table.current?.tap(1.1),
  });
  const r = Math.max(44, size * 0.84);
  return (
    <div ref={box} data-testid="hero" data-gift={type} className="absolute left-0 top-0" style={{ width: size, height: size, opacity: 0, willChange: 'transform' }}>
      <div style={{ transform: mirror < 0 ? 'scaleX(-1)' : undefined }}>
        <GiftTurntable ref={table} giftId={type} label={getGift(type).label} size={size} interactive={false} sway flat={!model} hold={flying} shine={type === 'rose' ? 1 : 0.8} rank={replay ? RANK.replay : big ? RANK.big : RANK.small} />
      </div>
      {(type === 'crown' || type === 'diamond') && [[24, 22, 700], [50, 14, 1050], [76, 24, 1500], [40, 60, 2100], [66, 46, 2600]].map(([x, y, d]) => (
        <svg key={d} aria-hidden viewBox="0 0 24 24" className="show-glint absolute" style={{ left: `${x}%`, top: `${y}%`, width: size * 0.2, height: size * 0.2, margin: -size * 0.1, animationDelay: `${d}ms` }}><path d={STAR} fill="#fff" /></svg>
      ))}
      <div ref={circle} style={{ position: 'absolute', left: '50%', top: '50%', width: r, height: r, margin: -r / 2, borderRadius: '50%', touchAction: 'none', pointerEvents: 'none' }}><div ref={drag.ref} className="h-full w-full rounded-full" style={{ touchAction: 'none' }} /></div>
      <style jsx global>{`
        @keyframes show-glint { 0%, 100% { transform: scale(0) rotate(0); opacity: 0; } 40% { transform: scale(1) rotate(35deg); opacity: 1; } }
        .show-glint { opacity: 0; pointer-events: none; animation: show-glint 620ms ease-in-out both; }
        @media (prefers-reduced-motion: reduce) { .show-glint { animation: none; } }
      `}</style>
    </div>
  );
});
