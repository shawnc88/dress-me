import type { ReactNode } from 'react';
import { GiftArt } from '@/components/gift/GiftArt';
import type { Hue } from '@/lib/hue';

interface PlayKeysProps {
  /** The creator's own hue: the table above has it, so these never repeat it. */
  hue: Hue;
  /** Left out when there are no gifts to count. */
  onCount?: () => void;
  onCalculator: () => void;
  onPractice: () => void;
}

/** The three things to play with under the gift table. */
export function PlayKeys({ hue, onCount, onCalculator, onPractice }: PlayKeysProps) {
  const [a, b] = (['blue', 'plum', 'teal'] as Hue[]).filter((h) => h !== hue);
  return (
    <div className={`grid gap-2 px-4 pb-6 pt-3 ${onCount ? 'grid-cols-3' : 'grid-cols-2'}`}>
      {onCount && (
        <Key hue="green" name="Count my money" onClick={onCount}>
          <GiftArt id="crown" size={50} className="-mr-4" /><GiftArt id="diamond" size={50} />
        </Key>
      )}
      <Key hue={a} name="Gift calculator" onClick={onCalculator}><CalculatorArt /></Key>
      <Key hue={b} name="Practice gifts" onClick={onPractice}><GiftArt id="rose" size={58} /></Key>
    </div>
  );
}

function Key({ hue, name, onClick, children }: { hue: Hue | 'green'; name: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} data-hue={hue} className="on-field no-select flex min-h-[122px] min-w-0 flex-col items-center gap-2 rounded-2xl px-1 pb-3 pt-3 text-center transition-opacity duration-[90ms] active:opacity-85">
      <span aria-hidden className="flex h-[58px] items-center justify-center">{children}</span>
      <span className="t-name max-w-[92px] text-balance leading-[19px]">{name}</span>
    </button>
  );
}

/** A small flat calculator: a display and six keys. */
function CalculatorArt() {
  return (
    <span className="flex h-[56px] w-[46px] flex-col gap-[5px] rounded-[10px] bg-[#07060E] p-[6px]">
      <span className="h-[14px] rounded-[4px] bg-hue-tint" />
      <span className="grid flex-1 grid-cols-3 gap-[4px]">
        {[0, 1, 2, 3, 4, 5].map((n) => <span key={n} className={`rounded-[3px] ${n === 5 ? 'bg-gold-400' : 'bg-[#F7F5FA]'}`} />)}
      </span>
    </span>
  );
}
