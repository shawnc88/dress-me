import { useEffect, useRef, useState } from 'react';
import { Heart } from 'lucide-react';
import { GiftArt } from '@/components/gift/GiftArt';
import { ApronIcon, count } from './ClipApron';

const BITS = [[-24, -40], [-9, -58], [8, -48], [23, -36], [0, -30]];

/** The heart under every video. Giving one fills it and throws a few small ones up. */
export function HeartButton({ liked, n, onClick }: { liked: boolean; n: number; onClick: () => void }) {
  const [burst, setBurst] = useState(0);
  const was = useRef(liked);
  useEffect(() => {
    if (liked && !was.current) setBurst((b) => b + 1);
    was.current = liked;
  }, [liked]);
  useEffect(() => {
    if (!burst) return;
    const t = setTimeout(() => setBurst(0), 700);
    return () => clearTimeout(t);
  }, [burst]);
  return (
    <ApronIcon label="Like" n={n} pressed={liked} onClick={onClick}>
      <span className="relative">
        <Heart aria-hidden size={24} strokeWidth={1.9} className={liked ? 'fill-current text-[#FF8DBB]' : ''} />
        {burst > 0 && (
          <span key={burst} aria-hidden data-burst className="pointer-events-none absolute inset-0 motion-reduce:hidden">
            {BITS.map(([x, y], i) => (
              <Heart key={i} size={12} strokeWidth={0} className="heart-bit absolute left-[6px] top-[6px] fill-current text-[#FF8DBB]" style={{ ['--x' as string]: `${x}px`, ['--y' as string]: `${y}px` }} />
            ))}
          </span>
        )}
      </span>
      <style jsx global>{`
        .heart-bit { animation: heart-bit 650ms cubic-bezier(.2,.8,.2,1) both; }
        @keyframes heart-bit {
          from { transform: scale(.4); opacity: 1; }
          60% { opacity: 1; }
          to { transform: translate(var(--x), var(--y)) scale(1); opacity: 0; }
        }
      `}</style>
    </ApronIcon>
  );
}

/** Opens the gift sheet; nothing is sent or charged by this tap. On your own video: only what it got. */
export function GiftButton({ name, n = 0, onClick }: { name: string; n?: number; onClick?: () => void }) {
  if (onClick) return <ApronIcon label={`Send ${name} a gift`} n={n} word="Gift" onClick={onClick}><GiftArt id="rose" size={30} className="-my-[3px]" /></ApronIcon>;
  if (!n) return null;
  return (
    <span role="img" aria-label={`${count(n)} ${n === 1 ? 'gift' : 'gifts'}`} className="flex h-[60px] w-10 flex-none flex-col items-center justify-center">
      <GiftArt id="rose" size={30} className="-my-[3px]" />
      <span aria-hidden className="mt-0.5 text-[13px] font-medium leading-[14px] tabular-nums text-secondary">{count(n)}</span>
    </span>
  );
}
