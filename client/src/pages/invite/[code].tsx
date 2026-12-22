import { useRouter } from 'next/router';
import { BackButton } from '@/components/ui/BackButton';
import { useEffect, useState } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import { fetchWithTimeout } from '@/utils/api';
import { CURRENCY } from '@/lib/currency';
import { claimPendingInvite, rememberInvite } from '@/lib/inviteClaim';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export default function InvitePage() {
  const router = useRouter();
  const { code } = router.query;
  const [streamId, setStreamId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [claimed, setClaimed] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  useEffect(() => setSignedIn(!!localStorage.getItem('token')), []);

  useEffect(() => {
    if (typeof code !== 'string') return;
    rememberInvite(code);

    // Track the referral click
    fetchWithTimeout(`${API_URL}/api/viral/referral/${encodeURIComponent(code)}`)
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (data?.streamId) setStreamId(data.streamId);
        // Signed in already: claim now. Otherwise it is claimed after signup.
        return claimPendingInvite();
      })
      .then(rewarded => {
        if (rewarded) setClaimed(true);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [code]);

  const go = 'q-btn q-btn-gold q-btn-lg w-full';
  return (
    <main className="mx-auto flex min-h-[calc(100dvh-env(safe-area-inset-top,0px))] max-w-[430px] flex-col bg-ground px-4 text-primary" style={{ paddingBottom: 'max(24px, env(safe-area-inset-bottom, 0px))' }}>
      <Head>
        <title>You&apos;re invited - Be With Me</title>
      </Head>
      <BackButton />
      <div className="my-auto pb-8 pt-24">
        <h1 className="t-h1">You&apos;re invited</h1>
        <p className="mt-3 text-chat text-secondary">
          Someone you know sent you this link. On Be With Me, people go live and you talk with them while it happens.
        </p>
        {claimed && <p role="status" className="t-name mt-5 rounded-2xl bg-ink-900 p-4">25 free {CURRENCY.many} added</p>}
      </div>
      {!loading && (
        <div className="flex flex-col gap-3">
          {streamId ? (
            <Link href={`/stream/${streamId}`} className={go}>Go to the show</Link>
          ) : (
            <Link href={signedIn ? '/' : '/auth/signup'} className={go}>{signedIn ? 'Go to Home' : 'Sign up'}</Link>
          )}
          {!signedIn && <Link href="/" className="q-btn q-btn-quiet q-btn-lg w-full">Look around first</Link>}
        </div>
      )}
    </main>
  );
}
