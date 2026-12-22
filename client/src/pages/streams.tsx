import Head from 'next/head';
import { useRouter } from 'next/router';
import { useEffect } from 'react';

/** Live now and the next shows are the Live tab on Home. The address stays, so old links keep working. */
export default function StreamsRedirect() {
  const router = useRouter();
  useEffect(() => {
    if (router.isReady) router.replace({ pathname: '/', query: { ...router.query, tab: 'live' } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router.isReady]);
  return (
    <>
      <Head><title>Be With Me</title></Head>
      <main className="min-h-[100dvh] bg-ground" />
    </>
  );
}
