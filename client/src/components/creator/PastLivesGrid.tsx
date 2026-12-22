import Link from 'next/link';
import { Lock, Play } from 'lucide-react';
import { openPlusPaywall } from '@/lib/plus';
import { endedLabel } from '@/lib/replays';

export interface PastLive {
  id: string;
  title: string;
  endedAt: string | null;
  peakViewers?: number | null;
  /** Inside the free window: anyone can watch. Outside it: Plus, or the owner. */
  free: boolean;
  thumbUrl: string | null;
}

/**
 * A creator's recorded shows as profile tiles. Free ones (and every one, for
 * the owner or a Plus member) open the replay; the rest open the Plus sheet.
 */
export function PastLivesGrid({
  lives,
  unlocked = false,
  className = 'grid grid-cols-3 gap-0.5 mt-0.5',
}: {
  lives: PastLive[];
  /** Owner or Plus member: nothing is locked. */
  unlocked?: boolean;
  className?: string;
}) {
  return (
    <div className={className}>
      {lives.map((l) => {
        const open = l.free || unlocked;
        const inner = (
          <>
            {l.thumbUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={l.thumbUrl} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-tertiary">
                {open ? <Play className="w-6 h-6" strokeWidth={1.9} /> : <Lock className="w-6 h-6" strokeWidth={1.9} />}
              </div>
            )}
            <div className="scrim-bottom !h-24" aria-hidden />
            {!open && l.thumbUrl && (
              <span className="absolute right-1.5 top-1.5 flex h-7 w-7 items-center justify-center rounded-full bg-[rgb(7_6_14/0.58)] text-[#fff]"><Lock className="h-4 w-4" strokeWidth={1.9} /></span>
            )}
            <div className="absolute inset-x-2 bottom-1.5 text-left">
              <p className="truncate text-label text-[#fff]">{l.title}</p>
              <p className="truncate text-[13px] leading-4 text-[#fff]/80">{open ? endedLabel(l.endedAt) : 'With Plus'}</p>
            </div>
          </>
        );
        const cls = 'relative block aspect-[9/16] bg-ink-900 overflow-hidden transition-opacity duration-[90ms] active:opacity-60';
        return open ? (
          <Link key={l.id} href={`/replay/${l.id}`} className={cls} aria-label={`Watch ${l.title}`}>
            {inner}
          </Link>
        ) : (
          <button key={l.id} type="button" onClick={() => openPlusPaywall('replay')} className={cls} aria-label={`${l.title}, older replays are part of Plus`}>
            {inner}
          </button>
        );
      })}
    </div>
  );
}
