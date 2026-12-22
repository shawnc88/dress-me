/**
 * /replays — the last 14 days from creators you follow.
 *
 * The shelf is deliberately a shelf, not a feed: portrait tiles in two columns,
 * the show's own frame doing the selling, the creator and the night it happened
 * underneath. Fourteen days is the whole promise, so the window is stated once
 * at the top and never repeated on every tile.
 *
 * Non-Plus: the server answers 403 PLUS_REQUIRED with a `preview` array, so the
 * locked state shows the REAL last few shows behind a gold lock — the upsell is
 * "these exact nights", never a generic feature list.
 *
 * Contract: GET /api/replays?following=1 → rows, or 403 { preview: [...] }.
 * A 404 means replays aren't on this server yet: the page is simply empty.
 */
import { useEffect, useState } from 'react';
import { goBack } from '@/lib/back';
import Head from 'next/head';
import Link from 'next/link';
import { motion, useReducedMotion } from 'framer-motion';
import { ChevronLeft, Lock, Play } from 'lucide-react';
import { Portrait } from '@/components/gift/primitives';
import { ReplayGlyph } from '@/components/plus/PlusGlyphs';
import { openPlusPaywall, usePlus } from '@/lib/plus';
import { trackPlusPromptShown } from '@/lib/analytics';
import { endedLabel, replayRowsFrom, replayThumb, type ReplayRow } from '@/lib/replays';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export default function ReplaysPage() {
  const reduce = useReducedMotion();
  const { plus, plusPurchasable } = usePlus();
  const [rows, setRows] = useState<ReplayRow[]>([]);
  const [locked, setLocked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [available, setAvailable] = useState(true);

  useEffect(() => {
    let alive = true;
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
    fetch(`${API_URL}/api/replays?following=1`, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    })
      .then(async (res) => {
        if (!alive) return;
        if (res.status === 404 || res.status === 501) { setAvailable(false); return; }
        const body = await res.json().catch(() => null);
        if (res.status === 403) {
          setLocked(true);
          setRows(replayRowsFrom(body).slice(0, 6));
          return;
        }
        if (!res.ok) return;
        setRows(replayRowsFrom(body));
      })
      .catch(() => {})
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);

  // The locked shelf is a Plus prompt — report it once, like every other.
  useEffect(() => {
    if (locked) trackPlusPromptShown('replay', { surface: 'replays_shelf' });
  }, [locked]);

  return (
    <>
      <Head><title>Replays · Be With Me</title></Head>

      <div className="min-h-screen bg-base surface-cinema pb-28">
        <div
          className="px-4"
          style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 10px)' }}
        >
          <div className="mx-auto max-w-[630px]">
            <Link href="/profile" onClick={(e) => { e.preventDefault(); goBack('/profile'); }} className="tap inline-flex min-h-[44px] items-center gap-1 text-[13px] text-tertiary">
              <ChevronLeft className="h-4 w-4" />
              Profile
            </Link>

            <div className="mt-1 flex items-end justify-between gap-3">
              <h1 className="font-display text-[34px] leading-none tracking-[-0.02em] text-white">Replays</h1>
              <span className="pb-1 text-gold-300"><ReplayGlyph size={26} /></span>
            </div>
            <p className="mt-1.5 text-[13px] leading-relaxed text-tertiary">
              The last 14 days from creators you follow. Shows drop off the shelf when they turn 15.
            </p>

            {/* ─── Locked: the real nights, behind the lock ─── */}
            {locked && (
              <div className="mt-4 rounded-[20px] border border-gold-400/35 bg-gold-400/[0.06] px-4 py-3.5">
                <div className="flex items-start gap-2.5">
                  <span className="mt-px flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gold-400/15 text-gold-300">
                    <Lock className="h-3.5 w-3.5" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[14px] font-bold text-white">
                      Replays from the last 14 days are a Plus thing
                    </p>
                    <p className="mt-0.5 text-[12px] leading-relaxed text-tertiary">
                      Everything your creators did this fortnight, whenever you want it.
                    </p>
                  </div>
                </div>
                {plusPurchasable && (
                  <motion.button
                    whileTap={reduce ? undefined : { scale: 0.97 }}
                    onClick={() => openPlusPaywall('replay')}
                    className="glimmer btn-couture no-select mt-3 w-full min-h-[48px] overflow-hidden text-[14px]"
                  >
                    Join Plus · $7.99/mo
                  </motion.button>
                )}
              </div>
            )}

            {/* ─── The shelf ─── */}
            {loading ? (
              <div className="mt-4 grid grid-cols-2 gap-3" aria-hidden>
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="aspect-[9/16] animate-pulse rounded-[18px] bg-white/[0.04]" />
                ))}
              </div>
            ) : rows.length > 0 ? (
              <div className="mt-4 grid grid-cols-2 gap-3">
                {rows.map((row) => (
                  <ReplayTile key={row.id} row={row} locked={locked && !plus} />
                ))}
              </div>
            ) : (
              <div className="mt-6 rounded-[20px] border border-hairline bg-white/[0.03] px-5 py-8 text-center">
                <span className="mx-auto block w-fit text-white/15"><ReplayGlyph size={30} /></span>
                <p className="mt-3 text-[15px] font-bold text-white">
                  {available ? 'Nothing on the shelf yet' : 'Replays are coming'}
                </p>
                <p className="mx-auto mt-1.5 max-w-[34ch] text-[13px] leading-relaxed text-tertiary">
                  {available
                    ? 'Follow a few creators and their last two weeks show up here the morning after.'
                    : 'Follow the creators you like — their shows land here when replays open up.'}
                </p>
                <Link href="/search" className="mt-4 inline-flex min-h-[44px] items-center text-[13px] font-bold text-gold-300">
                  Find creators
                </Link>
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

function ReplayTile({ row, locked }: { row: ReplayRow; locked: boolean }) {
  const thumb = replayThumb(row);
  const body = (
    <>
      <div className="relative aspect-[9/16] overflow-hidden rounded-[18px] bg-ink-800">
        {thumb ? (
          <img
            src={thumb}
            alt=""
            loading="lazy"
            decoding="async"
            className={`h-full w-full object-cover ${
              locked ? 'blur-[6px] scale-105 opacity-70' : row.watched ? 'opacity-55' : ''
            }`}
          />
        ) : (
          <div
            className="h-full w-full"
            style={{
              background:
                'radial-gradient(70% 50% at 30% 0%,rgba(245,192,68,0.18),transparent 60%),linear-gradient(180deg,#1E1935,#0D0B18)',
            }}
          />
        )}
        <span
          className="pointer-events-none absolute inset-0"
          style={{ background: 'linear-gradient(180deg,transparent 45%,rgba(7,6,14,0.85) 100%)' }}
          aria-hidden
        />
        <span className="absolute bottom-2 left-2 flex items-center gap-1.5">
          <span
            className={`flex h-7 w-7 items-center justify-center rounded-full ${
              locked ? 'bg-gold-400/20 text-gold-300' : 'bg-white/15 text-white'
            } backdrop-blur-md`}
          >
            {locked ? <Lock className="h-3 w-3" aria-hidden /> : <Play className="h-3 w-3 fill-current" aria-hidden />}
          </span>
          <span className="text-[11px] font-bold text-white drop-shadow">
            {endedLabel(row.endedAt)}
            {!locked && row.watched ? ' · watched' : ''}
          </span>
        </span>
      </div>
      <div className="mt-1.5 flex items-center gap-1.5">
        <Portrait src={row.creatorAvatarUrl} size={20} accent="#F5C044" />
        <span className="truncate text-[11px] font-semibold text-tertiary">{row.creatorName || 'A creator'}</span>
      </div>
      <p className="mt-0.5 line-clamp-2 text-[13px] font-bold leading-tight text-white">{row.title}</p>
    </>
  );

  if (locked) {
    return (
      <button
        onClick={() => openPlusPaywall('replay')}
        className="text-left"
        aria-label={`${row.title} — Plus members only`}
      >
        {body}
      </button>
    );
  }
  return (
    <Link href={`/replay/${row.id}`} className="text-left">
      {body}
    </Link>
  );
}
