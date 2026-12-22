import Head from 'next/head';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import { useEffect, useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import { EmptyLine } from '@/components/ui/EmptyLine';
import type { ReelData } from '@/features/reels/ReelCard';
import { goBack } from '@/lib/back';
import { ApiError, apiFetch } from '@/utils/api';

const ReelFeed = dynamic(() => import('@/features/reels/ReelFeed').then((m) => m.ReelFeed), { ssr: false });

/** One clip from a link, with more behind it. */
export default function ReelDetailPage() {
  const router = useRouter();
  const id = typeof router.query.id === 'string' ? router.query.id : '';
  const [reel, setReel] = useState<ReelData | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'gone' | 'failed'>('loading');
  const [tries, setTries] = useState(0);

  useEffect(() => {
    if (!id) return;
    let live = true;
    setStatus('loading');
    apiFetch<{ reel: ReelData | null }>(`/api/reels/${id}`)
      .then((d) => {
        if (!live) return;
        setReel(d.reel);
        setStatus(d.reel ? 'ready' : 'gone');
      })
      .catch((e) => { if (live) setStatus(e instanceof ApiError && e.statusCode < 500 ? 'gone' : 'failed'); });
    return () => { live = false; };
  }, [id, tries]);

  return (
    <>
      <Head><title>{reel?.creator ? `${reel.creator.displayName} on Be With Me` : 'Be With Me'}</title></Head>
      {status === 'ready' && reel ? (
        <ReelFeed key={reel.id} seedReel={reel} showBack />
      ) : (
        <main className="under-notch mx-auto min-h-[100dvh] max-w-[430px] bg-ground px-4" style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 7px)' }}>
          <button type="button" onClick={() => goBack('/')} aria-label="Back" className="top-action -ml-2.5">
            <ChevronLeft aria-hidden className="h-[26px] w-[26px]" strokeWidth={1.9} />
          </button>
          {status === 'gone' && <EmptyLine title="This clip isn't here" detail="It may have been taken down." action={{ label: 'Go to Home', href: '/' }} />}
          {status === 'failed' && <EmptyLine title="The clip didn't load." action={{ label: 'Try again', onClick: () => setTries((n) => n + 1) }} />}
        </main>
      )}
    </>
  );
}
