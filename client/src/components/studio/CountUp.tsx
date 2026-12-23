import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { GiftArt } from '@/components/gift/GiftArt';
import { EmptyLine } from '@/components/ui/EmptyLine';
import { FitText } from '@/components/ui/FitText';
import { GlassBottomSheet } from '@/components/ui/GlassBottomSheet';
import { currencyAmount } from '@/lib/currency';
import type { Hue } from '@/lib/hue';
import { dollars } from '@/lib/money';
import { countUp, usdOf, type GiftTableData, type Step } from '@/lib/studio/countUp';
import { countWords } from '@/lib/studio/pieces';
import { useReducedMotionSafe } from '@/lib/touch/useReducedMotionSafe';

const MINIMUM = 10; // dollars, the smallest payout
const day = (iso: string) => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(iso));

interface CountUpProps {
  open: boolean;
  onClose: () => void;
  hue: Hue;
  table: GiftTableData | 'failed' | undefined;
  onRetry?: () => void;
  /** Already on Earnings: the button closes this instead. */
  onEarnings?: boolean;
}

/** Their real money, counted with their real gifts. It looks; it can never start a payout. */
export default function CountUp({ open, onClose, hue, table, onRetry, onEarnings }: CountUpProps) {
  return (
    <GlassBottomSheet open={open} onClose={onClose} title="Count my money" maxHeight="94vh">
      {!table ? <p role="status" className="py-6 text-body text-secondary">Loading</p>
        : table === 'failed' ? <EmptyLine title="Can't count your money right now" detail="Your money is safe." action={onRetry && { label: 'Try again', onClick: onRetry }} />
          : <Count table={table} hue={hue} onDone={onEarnings ? onClose : undefined} />}
    </GlassBottomSheet>
  );
}

function Count({ table, hue, onDone }: { table: GiftTableData; hue: Hue; onDone?: () => void }) {
  const reduced = useReducedMotionSafe();
  // What was there when it opened: a refresh in the middle must not move the numbers under the eye.
  const [d, setD] = useState(table);
  const c = useMemo(() => countUp(d), [d]);
  const last = c.steps.length + 1; // each kind lands, then what already left comes off
  const [at, setAt] = useState(() => (reduced || !c.steps.length ? last : 0));
  const done = at >= last;
  // Once it has been counted, it follows the page it sits on.
  useEffect(() => { if (done) { setAt(Infinity); setD(table); } }, [done, table]);
  const each = Math.min(620, 4600 / Math.max(1, c.steps.length));
  useEffect(() => {
    if (done) return;
    const t = setTimeout(() => setAt((n) => n + 1), at === 0 ? 350 : at === c.steps.length ? 900 : each);
    return () => clearTimeout(t);
  }, [at, done, each, c.steps.length]);

  const { rate } = c.money;
  const landed = c.steps.slice(0, at);
  const now = landed[landed.length - 1];
  const sum = (to: Step['to']) => landed.filter((s) => s.to === to).pop()?.sum ?? 0;
  const { pendingThreads, balance, nextClearAt } = d.money;
  const canPay = c.money.available / rate >= MINIMUM && pendingThreads === 0;
  const go = 'q-btn q-btn-gold q-btn-lg w-full';
  const label = canPay ? 'Get paid' : onDone ? 'Done' : 'See earnings';

  return (
    <div onClick={() => { if (!done) setAt(last); }}>
      <div className="flex flex-col gap-2">
        {(c.money.held > 0 || c.steps.some((s) => s.to === 'held')) && (
          <Tray hue={hue} title="On hold" figure={done ? c.money.heldUsd : usdOf(sum('held'), rate)} landed={landed.filter((s) => s.to === 'held')} now={done ? undefined : now} rate={rate} settled={done} />
        )}
        {/* Nobody can say which gifts are left after a payout, so this is "Cleared" until the rest has come off. */}
        <Tray hue="green" title={done ? 'Available' : 'Cleared'} figure={done ? c.money.availableUsd : usdOf(sum('cleared'), rate)} landed={done && c.lines.some((l) => ['paid', 'pending', 'other'].includes(l.key)) ? [] : landed.filter((s) => s.to === 'cleared')} now={done ? undefined : now} rate={rate} settled={done} />
      </div>
      {done ? (
        <>
          <dl className="pt-4 text-body tabular-nums">
            {c.lines.map((l) => (
              <div key={l.key} className="flex justify-between gap-4 py-1.5">
                <dt>{l.label}</dt>
                <dd>{l.key === 'sent' ? currencyAmount(l.threads) : `${l.threads < 0 ? '−' : '+'}${Math.abs(l.threads).toLocaleString('en-US')}`}</dd>
              </div>
            ))}
            <div className="t-name flex justify-between gap-4 border-t border-hairline py-2.5">
              <dt>Available</dt>
              <dd>{c.money.available.toLocaleString('en-US')} = {dollars(c.money.availableUsd)}</dd>
            </div>
          </dl>
          {nextClearAt && balance > 0 && <p className="pb-1 text-body text-secondary">The next gifts clear {day(nextClearAt)}.</p>}
          <div className="pt-3">
            {onDone ? <button type="button" onClick={onDone} className={go}>{label}</button> : <Link href="/dashboard/earnings" className={go}>{label}</Link>}
          </div>
          <p className="pt-3 text-body text-secondary">This counts gifts. Memberships are separate.</p>
        </>
      ) : (
        <button type="button" onClick={() => setAt(last)} className="q-btn q-btn-quiet q-btn-lg mt-4 w-full">Skip</button>
      )}
      <p className="sr-only" aria-live="polite">{done ? `Available ${c.money.availableUsd} dollars. On hold ${c.money.heldUsd} dollars.` : ''}</p>
    </div>
  );
}

function Tray({ hue, title, figure, landed, now, rate, settled }: { hue: Hue | 'green'; title: string; figure: string; landed: Step[]; now?: Step; rate: number; settled: boolean }) {
  const mine = now && landed.includes(now) ? now : undefined;
  return (
    <section data-hue={hue} aria-label={title} className="on-deep overflow-hidden rounded-[20px] px-4 pb-3 pt-3.5">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="t-name">{title}</h3>
        <p aria-hidden className="truncate text-body tabular-nums">{mine ? `${countWords(mine.type, mine.count)}, ${dollars(usdOf(mine.threads, rate))}` : ''}</p>
      </div>
      <FitText max={64} min={36} className="pt-3"><span className={`t-show ${hue === 'green' ? 'text-hue-tint' : ''}`}>{dollars(figure)}</span></FitText>
      <ul className="mt-2 flex flex-wrap gap-x-1.5" style={{ minHeight: settled && !landed.length ? 0 : 52 }}>
        {landed.map((s) => (
          <motion.li key={s.type} aria-label={countWords(s.type, s.count)} initial={{ y: -90, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ type: 'spring', stiffness: 420, damping: 22 }}
            className="flex items-center text-body font-semibold tabular-nums">
            <GiftArt id={s.type} size={52} className="-mx-1" />{s.count > 1 && s.count.toLocaleString('en-US')}
          </motion.li>
        ))}
      </ul>
    </section>
  );
}
