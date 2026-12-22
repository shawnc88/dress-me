import Link from 'next/link';
import { Lock, Play, Radio } from 'lucide-react';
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
              <div className="w-full h-full flex items-center justify-center bg-gradient-to-b from-white/[0.06] to-transparent">
                {open ? <Play className="w-5 h-5 text-white/25" /> : <Lock className="w-5 h-5 text-gold-300/70" />}
              </div>
            )}
            <div className="absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/80 to-transparent" aria-hidden />
            <span className="absolute top-1.5 left-1.5 inline-flex items-center gap-1 rounded-full bg-black/60 px-1.5 py-0.5 text-[10px] font-bold text-white">
              <Radio className="w-2.5 h-2.5" /> Was live
            </span>
            {!open && l.thumbUrl === null ? null : !open ? (
              <span className="absolute top-1.5 right-1.5 text-gold-300"><Lock className="w-3.5 h-3.5" /></span>
            ) : null}
            <div className="absolute bottom-1 left-1.5 right-1.5 text-left">
              <p className="text-[11px] font-semibold text-white leading-tight line-clamp-1">{l.title}</p>
              <p className="text-[10px] text-white/70">{endedLabel(l.endedAt)}</p>
            </div>
          </>
        );
        const cls = 'relative block aspect-[9/16] bg-white/5 overflow-hidden';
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
