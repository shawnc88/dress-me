import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { GiftArt } from '@/components/gift/GiftArt';
import { GiftFlood } from '@/components/room/GiftFlood';
import { GlassBottomSheet } from '@/components/ui/GlassBottomSheet';
import { giftHue, type Hue } from '@/lib/hue';
import { GIFTS_BY_COST, getGift, giftWords } from '@/lib/liveEffects/catalog';
import { useReducedMotionSafe } from '@/lib/touch/useReducedMotionSafe';
import { haptic } from '@/utils/native';
import PracticeThrow from './PracticeThrow';

const BIG = 300; // the same line the room draws between a big moment and a line of chat
const HOLD = 2500;
const HOW_MANY = [1, 10, 99];

/** Try every gift for free. No balance, no price in dollars, nobody else, and no way out of here to a real send. */
export default function PracticeTray({ open, onClose, hue }: { open: boolean; onClose: () => void; hue: Hue }) {
  return (
    <GlassBottomSheet open={open} onClose={onClose} title="Try the gifts" maxHeight="94vh">
      <Practice hue={hue} />
    </GlassBottomSheet>
  );
}

function Practice({ hue }: { hue: Hue }) {
  const still = useReducedMotionSafe();
  const stage = useRef<HTMLDivElement>(null);
  const [id, setId] = useState('rose');
  const [count, setCount] = useState(1);
  const [show, setShow] = useState<{ key: number; giftType: string; count: number; big: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const end = useCallback(() => { clearTimeout(timer.current); setShow(null); }, []);
  useEffect(() => () => clearTimeout(timer.current), []);

  const play = () => {
    clearTimeout(timer.current);
    const big = getGift(id).cost * count >= BIG;
    haptic(big ? 'medium' : 'light');
    setShow((was) => ({ key: (was?.key ?? 0) + 1, giftType: id, count, big }));
    timer.current = setTimeout(() => setShow(null), HOLD);
    stage.current?.scrollIntoView({ block: 'nearest' });
  };
  const name = getGift(id).label;

  return (
    <>
      <div className="sticky -top-1 z-[3] -mx-4 flex items-center gap-2.5 bg-ground px-4 pb-2.5 pt-1.5" style={{ backgroundColor: 'rgb(20 17 31)' }}>
        <b className="flex-none rounded-md bg-[#F7F5FA] px-2 py-0.5 text-[15px] leading-6 text-[#07060E]">Practice</b>
        <p className="text-body">Free. Nothing is sent and nobody sees this.</p>
      </div>

      <div className="-mx-4">
        <div ref={stage} data-hue={hue} className="on-field relative flex flex-col justify-between rounded-b-[28px] px-4 pb-4 pt-4" style={{ height: 'clamp(132px, 22vh, 190px)' }}>
          <p className="t-h2">Your stage</p>
          {show && !show.big && (
            <p key={show.key} role="status" className="text-chat"><b className="font-[650]">You</b> sent {giftWords(show.giftType, show.count)}<GiftArt id={show.giftType} size={28} className="-my-1.5 ml-2 align-middle" /></p>
          )}
        </div>
        {/* In a room this strip is the chat. A big gift fills it, as it does there. */}
        <div className="relative px-4 py-3" style={{ minHeight: 176 }}>
          <PracticeThrow id={id} name={count > 1 ? `${name} ×${count}` : name} stageRef={stage} onThrown={play} />
          <AnimatePresence>
            {show?.big && <GiftFlood key={show.key} m={{ giver: 'You', giftType: show.giftType, count: show.count }} x={60} still={still} compact={false} onSkip={end} />}
          </AnimatePresence>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-3">
        <div role="group" aria-label="How many" className="flex gap-1.5">
          {HOW_MANY.map((n) => (
            <button key={n} type="button" aria-pressed={count === n} onClick={() => { end(); setCount(n); }}
              className={`h-[52px] min-w-[52px] rounded-full px-3 text-[17px] font-semibold tabular-nums active:opacity-60 ${count === n ? 'bg-[#F7F5FA] text-[#07060E]' : 'bg-ink-800'}`}>{n}</button>
          ))}
        </div>
        <button type="button" onClick={play} className="q-btn q-btn-gold q-btn-lg flex-1">See it</button>
      </div>

      <div role="group" aria-label="Gifts" className="grid grid-cols-4 gap-1.5 pt-3">
        {GIFTS_BY_COST.map((g) => (
          <button key={g.id} type="button" aria-pressed={id === g.id} data-hue={giftHue(g.id)} onClick={() => { end(); setId(g.id); }}
            className={`flex min-h-[92px] min-w-0 flex-col items-center justify-center rounded-2xl pb-2 pt-1 active:opacity-85 ${id === g.id ? 'on-field' : ''}`}
            style={{ outline: id === g.id ? '2px solid #F5C044' : 'none', outlineOffset: -2 }}>
            <GiftArt id={g.id} size={54} />
            <span className="max-w-full truncate text-[14px] font-semibold leading-[18px]">{g.label}</span>
            {g.plusOnly && <span className="text-label font-normal">Plus gift</span>}
          </button>
        ))}
      </div>
    </>
  );
}
