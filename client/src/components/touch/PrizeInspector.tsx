import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { clamp, stepSpring, springDone } from '@/lib/touch/physics';
import { DOCK_PROJECT, TURN_GAIN } from '@/lib/touch/constants';
import { run } from '@/lib/touch/frameLoop';
import { useTouchDrag } from '@/lib/touch/useTouchDrag';
import { useReducedMotionSafe } from '@/lib/touch/useReducedMotionSafe';
import { getGift } from '@/lib/liveEffects/catalog';
import GiftTurntable from './GiftTurntable';
import { useSheetDrag } from './useSheetDrag';
import { portalRoot } from './portalRoot';
import PlusBadge from '@/components/plus/PlusBadge';
import { VipBadge } from '@/components/ui/VipBadge';

export type PrizeItem =
  | { kind: 'gift'; giftId: string }
  | { kind: 'badge'; badge: 'plus' | 'vip' | 'supporter' | 'elite' | 'inner_circle' | 'streak_7' | 'streak_30' }
  | { kind: 'streak'; days: number; reward: string }
  | { kind: 'prize'; title: string; details?: string; valueUsd?: number; endsAt?: string };
export interface PrizeInspectorProps {
  open: boolean;
  onClose: () => void;
  item: PrizeItem;
  /** Real facts only: when, from whom, what it does. */
  facts?: { label: string; value: string }[];
  action?: ReactNode;
}
const BADGE = { plus: 'Plus', vip: 'VIP', supporter: 'Supporter', elite: 'Elite', inner_circle: 'Inner Circle', streak_7: '7-day streak', streak_30: '30-day streak' };
const TIERS = new Set<string>(['vip', 'supporter', 'elite', 'inner_circle']);
export const titleOf = (i: PrizeItem) =>
  i.kind === 'gift' ? getGift(i.giftId).label : i.kind === 'badge' ? BADGE[i.badge] : i.kind === 'streak' ? `${i.days}-day streak` : i.title;

/** Any title fits the card: long ones and long words get smaller type, then an ellipsis. It is printed in full below. */
function CardTitle({ text }: { text: string }) {
  const word = Math.max(...text.split(/\s+/).map((w) => w.length));
  const size = Math.max(18, Math.min(text.length <= 24 ? 34 : text.length <= 48 ? 26 : 21, Math.floor(176 / (word * 0.58))));
  return (
    <span className="overflow-hidden font-display font-extrabold leading-[1.1] text-white [overflow-wrap:anywhere]"
      style={{ fontSize: size, display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: Math.floor(180 / (size * 1.1)) }}>{text}</span>
  );
}

/** The card is for looking at; every word on it is also plain text below, so assistive tech skips the card. */
function TwoSided({ front, back, spoken }: { front: ReactNode; back: ReactNode; spoken: string }) {
  const reduced = useReducedMotionSafe();
  const card = useRef<HTMLDivElement>(null);
  const a = useRef(0), from = useRef(0), stop = useRef(() => {});
  const [side, setSide] = useState(0);
  const put = (n: number) => { a.current = n; if (card.current) card.current.style.transform = `rotateY(${n}deg)`; };
  const settle = (to: number, v = 0) => {
    stop.current();
    setSide(Math.abs(Math.round(to / 180)) % 2);
    if (reduced) { put(to); return; }
    let s = { x: a.current, v };
    stop.current = run((dt) => { s = stepSpring(s, to, dt, { stiffness: 160, damping: 22, mass: 1 }); const d = springDone(s, to); put(d ? to : s.x); return !d; });
  };
  useEffect(() => () => stop.current(), []);
  const drag = useTouchDrag({
    accept: (dx, dy) => Math.abs(dx) >= Math.abs(dy),
    onStart: () => { stop.current(); from.current = a.current; },
    onMove: (i) => put(from.current + i.dx * TURN_GAIN),
    onEnd: (i) => {
      const v = i.vx * TURN_GAIN, near = Math.round(from.current / 180);
      settle(clamp(Math.round((a.current + v * DOCK_PROJECT) / 180), near - 1, near + 1) * 180, v);
    },
    onCancel: () => settle(Math.round(a.current / 180) * 180),
  });
  const face = 'absolute inset-0 flex flex-col justify-between rounded-3xl bg-[#1E1B2E] p-5 text-left';
  return (
    <div className="flex flex-col items-center gap-3">
      <div ref={drag.ref} aria-hidden data-testid="prize-card" style={{ width: 216, height: 272, perspective: 900, touchAction: 'pan-y', cursor: 'grab' }} className="select-none">
        <div ref={card} className="relative h-full w-full" style={{ transformStyle: 'preserve-3d' }}>
          <div className={face} style={{ backfaceVisibility: 'hidden', WebkitBackfaceVisibility: 'hidden' }}>{front}</div>
          <div className={face} style={{ backfaceVisibility: 'hidden', WebkitBackfaceVisibility: 'hidden', transform: 'rotateY(180deg)' }}>{back}</div>
        </div>
      </div>
      <button type="button" onClick={() => settle((Math.round(a.current / 180) + 1) * 180)} className="h-11 rounded-full bg-[#1E1B2E] px-4 text-[14px] font-semibold text-white">
        {side ? 'Show front' : 'Show back'}
      </button>
      <p className="sr-only" aria-live="polite">{side ? `Back: ${spoken}` : ''}</p>
    </div>
  );
}

export default function PrizeInspector(p: PrizeInspectorProps) {
  return p.open && typeof document !== 'undefined' ? createPortal(<Inner {...p} />, portalRoot()) : null;
}
function Inner({ onClose, item, facts = [], action }: PrizeInspectorProps) {
  const reduced = useReducedMotionSafe();
  const box = useRef<HTMLDivElement | null>(null), veil = useRef<HTMLDivElement>(null), body = useRef<HTMLDivElement>(null);
  const { sheetProps } = useSheetDrag({ onClose, scrollRef: body, backdropRef: veil, closeAt: 96 });
  const title = titleOf(item);
  const closeRef = useRef(onClose); closeRef.current = onClose;
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>('[data-close]')?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { closeRef.current(); return; }
      if (e.key !== 'Tab' || !box.current) return;
      const f = [...box.current.querySelectorAll<HTMLElement>('button:not([disabled]),a[href],[tabindex="0"]')];
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); back?.focus?.(); };
  }, []);
  useEffect(() => { if (!reduced) body.current?.animate?.([{ transform: 'translateY(40px) scale(.94)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)' }); }, [reduced]);

  const big = 'font-display text-[34px] font-extrabold leading-[1.05] text-white';
  const small = 'text-[14px] leading-5 text-white/75';
  const ends = item.kind === 'prize' && item.endsAt ? new Date(item.endsAt).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' }) : '';
  const rows = [
    ...(item.kind === 'streak' ? [{ label: 'Reward', value: item.reward }] : []),
    ...(item.kind === 'prize' && item.valueUsd != null ? [{ label: 'Value', value: `$${item.valueUsd.toLocaleString()}` }] : []),
    ...(ends ? [{ label: 'Ends', value: ends }] : []),
    ...facts,
  ];
  const details = item.kind === 'prize' ? item.details : undefined;
  const spoken = [details, ...rows.map((r) => `${r.label}: ${r.value}`)].filter(Boolean).map((t) => String(t).replace(/\.$/, '')).join('. ') || title;
  return (
    <div className="fixed inset-0 z-[100]">
      <div ref={veil} className="absolute inset-0 bg-[#07060E]" onClick={onClose} aria-hidden />
      <div {...sheetProps} role="dialog" aria-modal="true" aria-label={title} className="absolute inset-0 mx-auto flex max-w-[480px] flex-col">
        <div ref={box} className="flex min-h-0 flex-1 flex-col">
          <div className="flex justify-end px-3" style={{ paddingTop: 'max(12px, env(safe-area-inset-top))' }}>
            <button data-close type="button" onClick={onClose} aria-label="Close" className="grid h-11 w-11 place-items-center rounded-full bg-[#1E1B2E] text-[22px] text-white">&times;</button>
          </div>
          <div ref={body} className="min-h-0 flex-1 overflow-y-auto px-5 pb-10 pt-4">
            <div className="flex justify-center">
              {item.kind === 'gift' && <GiftTurntable giftId={item.giftId} label={title} size={264} buttons sway />}
              {item.kind === 'badge' && <TwoSided spoken={spoken} front={
                item.badge === 'plus' ? <><PlusBadge size="xl" title="" className="h-24 w-24" /><span className={big}>{title}</span></>
                : TIERS.has(item.badge) ? <span className="m-auto" style={{ transform: 'scale(1.6)' }}><VipBadge tier={item.badge} size="md" /></span>
                : <><span className={small}>Badge</span><span className={big}>{title}</span></>} back={<Facts facts={facts} />} />}
              {item.kind === 'streak' && <TwoSided spoken={spoken} front={<><span className="font-display text-[112px] font-extrabold leading-none text-white">{item.days}</span><span className="text-[17px] font-semibold text-white">days in a row</span></>} back={<><span className={small}>Reward</span><span className="text-[22px] font-bold leading-7 text-white">{item.reward}</span></>} />}
              {item.kind === 'prize' && <TwoSided spoken={spoken} front={<><span className={small}>Prize</span><CardTitle text={item.title} /></>}
                back={<><span className="line-clamp-6 text-[16px] leading-6 text-white [overflow-wrap:anywhere]">{item.details || item.title}</span><span className={small}>{[item.valueUsd != null && `Value $${item.valueUsd.toLocaleString()}`, ends && `Ends ${ends}`].filter(Boolean).join('. ')}</span></>} />}
            </div>
            {/* A badge is its own name; printing it again says nothing. */}
            {item.kind !== 'badge' && <h2 className={`${big} mt-7 [overflow-wrap:anywhere]`}>{title}</h2>}
            {details && <p className="mt-3 text-[16px] leading-6 text-white">{details}</p>}
            {rows.length > 0 && <div className="mt-4"><Facts facts={rows} /></div>}
            {action && <div className="mt-6">{action}</div>}
          </div>
        </div>
      </div>
    </div>
  );
}
function Facts({ facts }: { facts: { label: string; value: string }[] }) {
  return <dl className="w-full space-y-2">{facts.map((f) => <div key={f.label} className="flex justify-between gap-4 text-[15px] leading-5"><dt className="text-white/70">{f.label}</dt><dd className="text-right font-semibold text-white">{f.value}</dd></div>)}</dl>;
}
