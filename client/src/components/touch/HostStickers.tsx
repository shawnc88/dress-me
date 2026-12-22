import { useCallback, useRef, useState } from 'react';
import { clamp } from '@/lib/touch/physics';
import { useTouchDrag } from '@/lib/touch/useTouchDrag';
import { getGift } from '@/lib/liveEffects/catalog';

export interface HostSticker { id: string; giftId?: string; text?: string; x: number; y: number; scale: number }
export interface Zone { x0: number; x1: number; y0: number; y1: number }
export interface HostStickersProps { items: HostSticker[]; editable?: boolean; safeZone?: Zone; onChange?: (items: HostSticker[]) => void }
export const FACE: Zone = { x0: 0.3, x1: 0.7, y0: 0.15, y1: 0.6 };

/** Nearest allowed centre, given the sticker's half size (all as fractions of the picture). */
export function keepClear(x: number, y: number, hw: number, hh: number, f: Zone = FACE) {
  const minY = 0.14 + hh, maxY = 0.75 - hh;
  const cx = clamp(x, hw + 0.02, 0.98 - hw), cy = clamp(y, minY, maxY);
  if (cx <= f.x0 - hw || cx >= f.x1 + hw || cy <= f.y0 - hh || cy >= f.y1 + hh) return { x: cx, y: cy };
  const spots = [{ x: f.x0 - hw, y: cy }, { x: f.x1 + hw, y: cy }, { x: cx, y: f.y1 + hh }]
    .filter((s) => s.x >= hw && s.x <= 1 - hw && s.y <= maxY)
    .sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy));
  return spots[0] ?? { x: cx, y: maxY };
}

function Sticker({ s, editable, zone, chosen, onChoose, onPlace }: { s: HostSticker; editable: boolean; zone: Zone; chosen: boolean; onChoose: () => void; onPlace: (x: number, y: number) => void }) {
  const el = useRef<HTMLDivElement | null>(null);
  const offset = (dx: number, dy: number) => { if (el.current) el.current.style.transform = `translate(-50%,-50%) translate3d(${dx}px,${dy}px,0)`; };
  const place = (dx: number, dy: number) => {
    const n = el.current, p = n?.offsetParent as HTMLElement | null;
    offset(0, 0);
    if (!n || !p) return;
    const c = keepClear(s.x + dx / p.clientWidth, s.y + dy / p.clientHeight, n.offsetWidth / 2 / p.clientWidth, n.offsetHeight / 2 / p.clientHeight, zone);
    onPlace(c.x, c.y);
  };
  const drag = useTouchDrag({ disabled: !editable, onStart: onChoose, onMove: (i) => offset(i.dx, i.dy), onEnd: (i) => place(i.dx, i.dy), onCancel: () => offset(0, 0), onTap: onChoose });
  const set = useCallback((n: HTMLDivElement | null) => { el.current = n; drag.ref(n); }, [drag.ref]);
  const label = s.text ?? getGift(s.giftId ?? '').label, w = 72 * s.scale;
  return (
    <div ref={set} role={editable ? 'button' : 'img'} aria-label={editable ? `${label}. Arrow keys move it` : label} tabIndex={editable ? 0 : -1} onFocus={editable ? onChoose : undefined}
      onKeyDown={(e) => { const d = { ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16] }[e.key]; if (d && editable) { e.preventDefault(); place(d[0], d[1]); } }}
      className="absolute select-none rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-[#F5C044]"
      style={{ left: `${s.x * 100}%`, top: `${s.y * 100}%`, transform: 'translate(-50%,-50%)', touchAction: 'none', pointerEvents: editable ? 'auto' : 'none', boxShadow: chosen ? '0 0 0 2px #fff' : undefined }}>
      {s.text ? <span className="block whitespace-nowrap rounded-xl bg-[#07060E] px-3 py-2 font-bold text-white" style={{ fontSize: 17 * s.scale }}>{s.text.slice(0, 24)}</span>
        // eslint-disable-next-line @next/next/no-img-element
        : <img src={`/gifts/thumbs/${s.giftId}.png`} alt="" width={w} height={w} draggable={false} style={{ width: w, height: w, objectFit: 'contain' }} />}
    </div>
  );
}
/** Demo only until a server event carries stickers: viewers cannot see these yet. */
export default function HostStickers({ items, editable = false, safeZone = FACE, onChange }: HostStickersProps) {
  const [pick, setPick] = useState<string | null>(null);
  const three = items.slice(0, 3), cur = three.find((i) => i.id === pick);
  const patch = (id: string, p: Partial<HostSticker>) => onChange?.(items.map((i) => (i.id === id ? { ...i, ...p } : i)));
  const b = 'pointer-events-auto h-11 rounded-full bg-[#07060E] px-3 text-[13px] font-semibold text-white';
  return (
    <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
      {three.map((s) => <Sticker key={s.id} s={s} editable={editable} zone={safeZone} chosen={editable && pick === s.id} onChoose={() => setPick(s.id)} onPlace={(x, y) => patch(s.id, { x, y })} />)}
      {editable && cur && (
        <div className="absolute inset-x-0 bottom-3 flex justify-center gap-1">
          <button type="button" className={b} onClick={() => patch(cur.id, { scale: Math.max(0.7, cur.scale - 0.15) })}>Smaller</button>
          <button type="button" className={b} onClick={() => patch(cur.id, { scale: Math.min(1.5, cur.scale + 0.15) })}>Bigger</button>
          <button type="button" className={b} onClick={() => { onChange?.(items.filter((i) => i.id !== cur.id)); setPick(null); }}>Remove</button>
        </div>
      )}
    </div>
  );
}
