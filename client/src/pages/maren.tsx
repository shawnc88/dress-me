/**
 * /maren — Maren Solis, an AI host made by Be With Me.
 *
 * She is a labelled AI character, not a creator account: she cannot go live,
 * cannot be followed, gifted or subscribed to, and nothing on this page takes
 * money. Her job is to explain the app and hand people to the real creators.
 * PUBLIC, no auth, SSR-safe.
 */
import { currencyAmount } from '@/lib/currency';
import Head from 'next/head';
import { BackButton } from '@/components/ui/BackButton';
import Link from 'next/link';
import { useEffect, useState } from 'react';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

interface RoomCard {
  id: string;
  title: string;
  status: string;
  scheduledFor: string | null;
  creator?: { user?: { username: string; displayName: string; avatarUrl: string | null } };
}

const STEPS = [
  ['Creators go live', 'Cooking, training, talking. Whatever they already do.'],
  ['Fans send gifts and join memberships', 'That is how creators get paid here.'],
  ['Members can be invited on stage', 'The creator picks who joins.'],
];

export default function MarenHost() {
  const [rooms, setRooms] = useState<RoomCard[]>([]);

  useEffect(() => {
    let cancelled = false;
    Promise.all(
      ['LIVE', 'SCHEDULED'].map((status) =>
        fetch(`${API_URL}/api/streams?status=${status}&limit=6`)
          .then((r) => (r.ok ? r.json() : { streams: [] }))
          .catch(() => ({ streams: [] })),
      ),
    ).then(([live, soon]) => {
      if (!cancelled) setRooms([...(live.streams || []), ...(soon.streams || [])].slice(0, 8));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <>
      <Head>
        <title>Maren Solis · AI host · Be With Me</title>
        <meta
          name="description"
          content="Maren is an AI host made by Be With Me. She is not a real person and does not go live. She shows you around and points you to the real creators who do."
        />
        <meta property="og:title" content="Maren Solis · AI host made by Be With Me" />
        <meta property="og:image" content="https://bewithme.live/hosts/maren.jpg" />
      </Head>

      <main className="min-h-screen celebration-canvas text-white">
      <BackButton />
        <div className="mx-auto max-w-[560px] pb-16">
          {/* Portrait, with the disclosure on the image itself */}
          <div className="relative">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/hosts/maren.jpg" alt="Maren Solis, an AI-generated character, cooking in a kitchen" className="w-full aspect-[4/5] object-cover object-top" />
            <div className="absolute inset-x-0 bottom-0 h-40 bg-gradient-to-t from-ink-950 to-transparent" aria-hidden />
            <span className="absolute left-[68px] top-[14px] rounded-full bg-black/70 px-3 py-1.5 text-[13px] font-bold tracking-wide text-white">
              AI-generated character
            </span>
          </div>

          <div className="px-5 -mt-10 relative">
            <p className="text-[13px] font-bold uppercase tracking-[0.22em] text-gold-400">AI host · made by Be With Me</p>
            <h1 className="mt-1 text-4xl font-extrabold tracking-tight">Maren Solis</h1>
            <p className="mt-3 text-[15px] leading-relaxed text-secondary">
              I&apos;m Maren, an AI host made by Be With Me. I&apos;m not a real person and I don&apos;t go live.
              I&apos;m here to show you around and point you to the real creators who do.
            </p>

            <h2 className="mt-9 text-[13px] font-bold uppercase tracking-[0.22em] text-tertiary">How Be With Me works</h2>
            <ol className="mt-3 space-y-3">
              {STEPS.map(([title, sub], i) => (
                <li key={title} className="flex gap-3.5">
                  <span className="mt-0.5 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full border border-gold-400/40 text-[13px] font-bold text-gold-400">
                    {i + 1}
                  </span>
                  <div>
                    <p className="text-[15px] font-semibold">{title}</p>
                    <p className="text-[13px] text-tertiary">{sub}</p>
                  </div>
                </li>
              ))}
            </ol>

            <h2 className="mt-9 text-[13px] font-bold uppercase tracking-[0.22em] text-tertiary">Real creators, live and coming up</h2>
            {rooms.length > 0 ? (
              <ul className="mt-3 space-y-2">
                {rooms.map((r) => {
                  const u = r.creator?.user;
                  const live = r.status === 'LIVE';
                  return (
                    <li key={r.id}>
                      <Link
                        href={live ? `/stream/${r.id}` : u ? `/profile/${u.username}` : '/streams'}
                        className="flex items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.04] p-3 min-h-[64px]"
                      >
                        <span className="h-11 w-11 flex-shrink-0 overflow-hidden rounded-full bg-white/10">
                          {u?.avatarUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={u.avatarUrl} alt="" className="h-full w-full object-cover" />
                          ) : (
                            <span className="flex h-full w-full items-center justify-center text-sm font-bold">
                              {(u?.displayName || '?').charAt(0)}
                            </span>
                          )}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[15px] font-semibold">{u?.displayName || 'A creator'}</span>
                          <span className="block truncate text-[13px] text-tertiary">{r.title}</span>
                        </span>
                        <span className={`flex-shrink-0 rounded-full px-2.5 py-1 text-[13px] font-bold ${live ? 'bg-live text-white' : 'border border-gold-400/40 text-gold-300'}`}>
                          {live
                            ? 'LIVE'
                            : r.scheduledFor
                              ? new Date(r.scheduledFor).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })
                              : 'Soon'}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="mt-3 rounded-2xl border border-white/10 bg-white/[0.04] p-4 text-[14px] text-secondary">
                Nobody is live this minute.{' '}
                <Link href="/streams" className="font-semibold text-gold-400">
                  See the schedule
                </Link>{' '}
                or{' '}
                <Link href="/search" className="font-semibold text-gold-400">
                  find a creator to follow
                </Link>
                .
              </p>
            )}

            <section className="mt-9 rounded-3xl border border-gold-400/30 bg-gold-400/[0.06] p-5">
              <p className="text-[13px] font-bold uppercase tracking-[0.22em] text-gold-400">Are you a creator?</p>
              <p className="mt-2 text-2xl font-extrabold leading-tight tracking-tight">
                No algorithm decides if you get paid. Nobody can demonetize you here.
              </p>
              <p className="mt-3 text-[14px] leading-relaxed text-secondary">
                A gift of {currencyAmount(1000)} pays you $4.76. Founding creators keep 80% of net on memberships, locked for 12 months.
              </p>
              <Link
                href="/founding"
                className="mt-4 flex min-h-[52px] items-center justify-center rounded-full bg-gold-400 px-6 text-[15px] font-bold text-black"
              >
                Become a creator
              </Link>
            </section>

            <p className="mt-8 text-center text-[13px] leading-relaxed text-tertiary">
              Maren is a fictional AI character. Her image is AI-generated. She has no account, takes no payments and
              cannot be messaged.
            </p>
          </div>
        </div>
      </main>
    </>
  );
}
