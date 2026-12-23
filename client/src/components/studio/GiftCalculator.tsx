import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { GiftArt } from '@/components/gift/GiftArt';
import { portalRoot } from '@/components/touch/portalRoot';
import { FitText } from '@/components/ui/FitText';
import { GlassBottomSheet } from '@/components/ui/GlassBottomSheet';
import { CURRENCY, currencyAmount } from '@/lib/currency';
import type { Hue } from '@/lib/hue';
import { GIFTS_BY_COST, type GiftDef } from '@/lib/liveEffects/catalog';
import { MAX_EACH, addUp, clampCount, fromGifts, setCount, type Tally } from '@/lib/studio/calc';
import { countWords, type GiftCount } from '@/lib/studio/pieces';
import { useTouchDrag } from '@/lib/touch/useTouchDrag';
import { haptic } from '@/utils/native';

interface GiftCalculatorProps {
  open: boolean;
  onClose: () => void;
  hue: Hue;
  /** Their real gifts, for "Use my gifts". Empty or missing: no button. */
  gifts?: GiftCount[];
  /** Threads to a dollar, from the server. Missing: threads only. */
  rate?: number | null;
}

/** Tap gifts in and see what they come to. The tally stays while the studio is open. */
export default function GiftCalculator({ open, onClose, hue, gifts = [], rate }: GiftCalculatorProps) {
  const [tally, setTally] = useState<Tally>({});
  const [undo, setUndo] = useState<Tally | null>(null);
  const [older, setOlder] = useState(0);
  const [over, setOver] = useState(false);
  const display = useRef<HTMLDivElement>(null);
  const { threads, usd } = addUp(tally, rate);
  const chosen = GIFTS_BY_COST.filter((g) => tally[g.id]);

  const change = (id: string, to: (n: number) => number) => { setUndo(null); setOlder(0); setTally((t) => setCount(t, id, to(t[id] ?? 0))); };
  const add = (id: string, n = 1) => { haptic('light'); change(id, (x) => x + n); };
  useEffect(() => {
    if (!undo) return;
    const t = setTimeout(() => setUndo(null), 5000);
    return () => clearTimeout(t);
  }, [undo]);

  const list = chosen.map((g) => countWords(g.id, tally[g.id]));
  const words = list.length > 4 ? `${list.slice(0, 3).join(', ')} and ${list.length - 3} more kinds` : list.join(', ');
  const spoken = threads ? `${usd ? `${usd}, ` : ''}${currencyAmount(threads)}` : 'Nothing added yet';
  const [told, setTold] = useState('');
  useEffect(() => { const t = setTimeout(() => setTold(spoken), 600); return () => clearTimeout(t); }, [spoken]);

  return (
    <GlassBottomSheet open={open} onClose={onClose} title="Gift calculator" hue={hue} maxHeight="94vh" keepsText>
      {/* As tall as it gets from the start, so adding a line never moves a key from under the finger. */}
      <div style={{ minHeight: 'calc(94vh - 104px)' }}>
      {/* Stays in sight: it is also where a gift is dropped. */}
      <div className="sticky -top-1 z-[2] -mx-4 bg-hue-field px-4 pb-2.5 pt-1">
        <div ref={display} data-testid="calc-display" className="rounded-[20px] bg-[#07060E] px-5 pb-4 pt-6 text-right" style={{ outline: over ? '3px solid #F7F5FA' : 'none' }}>
          <FitText max={92} min={40} className="justify-end">
            <span className="t-show">{usd ?? threads.toLocaleString('en-US')}</span>
          </FitText>
          <p className="t-name mt-4 tabular-nums">{usd ? currencyAmount(threads) : CURRENCY.many}</p>
          <p className="line-clamp-2 min-h-[20px] text-body text-white/75">{words || 'Tap a gift, or drag it up here.'}</p>
        </div>
        <p className="pt-2.5 text-body">An estimate. This is not your balance.{usd ? '' : ' Dollars show when we can reach the server.'}</p>
        <p className="sr-only" aria-live="polite">{told}</p>
      </div>

      <div role="group" aria-label="Gifts" className="grid grid-cols-4 gap-2 pt-1">
        {GIFTS_BY_COST.map((g) => (
          <GiftKey key={g.id} gift={g} count={tally[g.id] ?? 0} onAdd={() => add(g.id)} onOver={setOver}
            inDisplay={(y) => { const r = display.current?.getBoundingClientRect(); return !!r && y < r.bottom; }} />
        ))}
      </div>
      {!!tally.halo && <p className="pt-2.5 text-body">Plus members send the Halo.</p>}

      <ul className="pt-3">
        {chosen.map((g) => (
          <li key={g.id} className="flex flex-wrap items-center gap-x-1.5 gap-y-1 py-1">
            <GiftArt id={g.id} size={40} />
            <span className="min-w-[72px] flex-1 text-body font-semibold">{countWords(g.id, tally[g.id]).replace(/^\S+ /, '')}</span>
            <span className="flex gap-1">
              <Small label={`One less ${g.label}`} onClick={() => { haptic('light'); change(g.id, (n) => n - 1); }}>&minus;</Small>
              <CountField label={`How many ${g.label}`} value={tally[g.id]} onChange={(n) => change(g.id, () => n)} />
              <Small label={`One more ${g.label}`} onClick={() => add(g.id)}>+</Small>
              <Small label={`Ten more ${g.label}`} onClick={() => add(g.id, 10)}>+10</Small>
            </span>
          </li>
        ))}
      </ul>

      <div className="flex flex-wrap gap-2 pt-3">
        {gifts.length > 0 && (
          <button type="button" className="q-btn q-btn-quiet q-btn-lg flex-[2]" onClick={() => { const r = fromGifts(gifts); setUndo(null); setTally(r.tally); setOlder(r.older); haptic('light'); }}>Use my gifts</button>
        )}
        {(chosen.length > 0 || undo) && (
          <button type="button" className="q-btn q-btn-quiet q-btn-lg flex-1" onClick={() => { if (undo) { setTally(undo); setUndo(null); } else { setUndo(tally); setTally({}); setOlder(0); } }}>{undo ? 'Undo' : 'Clear'}</button>
        )}
      </div>
      {older > 0 && <p role="status" className="pt-2.5 text-body">{older === 1 ? "1 older gift isn't in the list." : `${older.toLocaleString('en-US')} older gifts aren't in the list.`}</p>}
      </div>
    </GlassBottomSheet>
  );
}

function Small({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return <button type="button" aria-label={label} onClick={onClick} className="grid h-12 min-w-[48px] place-items-center rounded-xl bg-[#07060E] px-2 text-[17px] font-bold active:opacity-70">{children}</button>;
}

/** The number itself can be typed. While it is being typed it may be empty. */
function CountField({ label, value, onChange }: { label: string; value: number; onChange: (n: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input type="text" inputMode="numeric" aria-label={label} value={draft ?? String(value)} maxLength={7}
      onFocus={(e) => { setDraft(String(value)); e.currentTarget.select(); }}
      onChange={(e) => { const d = e.target.value.replace(/\D/g, ''); setDraft(d); if (Number(d) > 0) onChange(clampCount(Math.min(MAX_EACH, Number(d)))); }}
      onBlur={() => { if (draft !== null && !Number(draft)) onChange(0); setDraft(null); }}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
      style={{ width: Math.max(54, (draft ?? String(value)).length * 10.5 + 14) }}
      className="h-12 rounded-xl border-0 bg-[#07060E] p-0 text-center text-[17px] font-bold tabular-nums text-primary" />
  );
}

/** One gift on the calculator. Tap adds one; dragging it up onto the display does too. */
function GiftKey({ gift, count, onAdd, onOver, inDisplay }: { gift: GiftDef; count: number; onAdd: () => void; onOver: (on: boolean) => void; inDisplay: (y: number) => boolean }) {
  const fly = useRef<HTMLDivElement>(null);
  const was = useRef(false);
  const [held, setHeld] = useState(false);
  const mark = (on: boolean) => { if (on !== was.current) { was.current = on; onOver(on); if (on) haptic('light'); } };
  const end = () => { setHeld(false); mark(false); };
  const put = (x: number, y: number) => { if (fly.current) fly.current.style.transform = `translate3d(${x - 44}px,${y - 60}px,0)`; };
  const at = useRef({ x: 0, y: 0 });
  const drag = useTouchDrag({
    accept: (dx, dy) => dy < 0 && -dy > Math.abs(dx),
    holdScroll: (dx, dy) => dy < 0 && -dy > Math.abs(dx),
    onStart: (i) => { at.current = i; setHeld(true); },
    onMove: (i) => { at.current = i; put(i.x, i.y); mark(inDisplay(i.y)); },
    onEnd: (i) => { end(); if (inDisplay(i.y)) onAdd(); },
    onCancel: end,
  });
  useEffect(() => { if (held) put(at.current.x, at.current.y); }, [held]);
  return (
    <>
      <button ref={drag.ref} type="button" onClick={onAdd} aria-label={`Add a ${gift.label}, ${currencyAmount(gift.cost)}${count ? `. ${count} added` : ''}`}
        className="no-select relative flex min-h-[112px] min-w-0 flex-col items-center justify-end rounded-2xl bg-hue-deep px-0.5 pb-2 pt-1.5 active:opacity-85"
        style={{ touchAction: 'pan-y', outline: count ? '2px solid #F7F5FA' : 'none', outlineOffset: -2 }}>
        <GiftArt id={gift.id} size={58} className={held ? 'opacity-40' : ''} />
        <span className="max-w-full truncate text-[14px] font-semibold leading-[18px]">{gift.label}</span>
        <span className="text-label font-normal tabular-nums text-white/80">{gift.cost.toLocaleString('en-US')}</span>
        {count > 0 && <b className="absolute right-1 top-1 rounded-full bg-[#F7F5FA] px-2 text-[14px] leading-[22px] tabular-nums text-[#07060E]">{count.toLocaleString('en-US')}</b>}
      </button>
      {held && createPortal(
        <div ref={fly} aria-hidden className="pointer-events-none fixed left-0 top-0 z-[90]" style={{ willChange: 'transform' }}><GiftArt id={gift.id} size={88} /></div>, portalRoot())}
    </>
  );
}
