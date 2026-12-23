import Head from 'next/head';
import type { GetStaticProps } from 'next';
import { useEffect, useRef, useState } from 'react';
import { Stage } from '@/components/stage/Stage';
import { GiftShow, type ShowHandle } from '@/components/spectacle/GiftShow';
import { GIFTS_BY_COST } from '@/lib/liveEffects/catalog';
import { openReplay, tapHearts } from '@/lib/spectacle/replay';

/** 404 in production. TOUCH_DEMO=1 allows a local production build for measuring, never on Vercel production. */
export const getStaticProps: GetStaticProps = async () =>
  process.env.NODE_ENV === 'production' && !(process.env.TOUCH_DEMO === '1' && process.env.VERCEL_ENV !== 'production') ? { notFound: true } : { props: {} };

const NAMES = ['Ava', 'Nia', 'Marcus', 'Dee', 'Jordan', 'Theodora'];
const chip = 'min-h-[40px] rounded-full bg-[#1E1B2E] px-3 text-[13px] font-semibold text-white';

/** Every celebration over a moving picture, with a meter. Nothing here is sent or charged. ?video=url&bg=color */
export default function SpectacleDemo() {
  const show = useRef<ShowHandle>(null), meter = useRef<HTMLParagraphElement>(null), n = useRef(0);
  const [q, setQ] = useState<{ video?: string; bg?: string; host?: boolean }>({});
  const [times, setTimes] = useState(1);
  const push = (type: string, count = times, who = NAMES[n.current % NAMES.length]) => show.current?.push({ id: `d${++n.current}`, type, count, total: (GIFTS_BY_COST.find((g) => g.id === type)?.cost ?? 0) * count, giver: who, who });
  useEffect(() => {
    const u = new URLSearchParams(location.search);
    setQ({ video: u.get('video') ?? undefined, bg: u.get('bg') ?? undefined, host: u.has('host') });
    const w = window as unknown as Record<string, unknown>;
    w.push = push; w.tapHearts = tapHearts; w.openReplay = openReplay;
    let last = 0, gaps: number[] = [], r = requestAnimationFrame(function f(t) {
      if (last) gaps.push(t - last); last = t;
      if (gaps.length >= 60 && meter.current) { const s = [...gaps].sort((a, b) => b - a); meter.current.textContent = `${Math.round(60000 / gaps.reduce((a, b) => a + b, 0))} fps, worst ${Math.round(s[0])} ms. ${String(w.meter ?? '')}`; gaps = []; }
      r = requestAnimationFrame(f);
    });
    return () => cancelAnimationFrame(r);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const crowd = () => { let k = 0; const t = setInterval(() => { push('heart', 1); if (++k >= 300) clearInterval(t); }, 200); };
  return (
    <>
      <Head><title>Gift celebrations</title><meta name="robots" content="noindex" /></Head>
      <Stage mode="room" largest="room" media={q.video ? <video src={q.video} autoPlay muted loop playsInline crossOrigin="anonymous" /> : <div className="h-full w-full" style={{ background: q.bg ?? '#3a3346' }} />}
        top={<>
          <div className="flex h-11 items-center text-white"><b className="flex-1">Test room</b><button type="button" className="q-btn q-btn-sm q-btn-video">End</button></div>
          <div className="pointer-events-none absolute -inset-x-4" style={{ top: 'calc(-7px - env(safe-area-inset-top, 0px))', height: 'calc(var(--stage-h) + 72px)', zIndex: -1 }}>
            <GiftShow ref={show} host={q.host ? 'you' : 'Theo'} strip onFrame={(ms, level) => { const w = window as unknown as Record<string, unknown>; (w.draws ??= []) as number[]; (w.draws as number[]).push(ms); w.meter = `Draw ${ms.toFixed(1)} ms, level ${level}`; }} />
          </div>
        </>}
        apron={<div className="pt-20">
          <p ref={meter} className="pb-2 text-[13px] tabular-nums text-white/75">Measuring</p>
          <div className="flex flex-wrap gap-1.5">
            {GIFTS_BY_COST.map((g) => <button key={g.id} type="button" className={chip} onClick={() => push(g.id)}>{g.label}</button>)}
            <button type="button" className={chip} onClick={() => setTimes(times === 1 ? 10 : times === 10 ? 99 : 1)}>Send {times}</button>
            <button type="button" className={chip} onClick={crowd}>300 hearts in a minute</button>
            <button type="button" className={chip} onClick={() => { crowd(); setTimeout(() => push('diamond', 1), 4000); }}>Diamond during hearts</button>
            <button type="button" className={chip} onClick={() => openReplay({ giftType: 'crown', count: 1, from: 'Ava' })}>Replay</button>
          </div>
        </div>} />
    </>
  );
}
