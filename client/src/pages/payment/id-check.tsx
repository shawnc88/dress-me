import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useEffect, useState } from 'react';

/**
 * Where Stripe's ID check sends people back to. In a browser they go on to
 * Earnings. From the iPhone app the check runs in the phone's browser, where
 * they are usually not signed in: there it only has to send them to the app.
 */
export default function IdCheckBack() {
  const router = useRouter();
  const [signedOut, setSignedOut] = useState(false);
  useEffect(() => {
    if (localStorage.getItem('token')) router.replace('/dashboard/earnings');
    else setSignedOut(true);
  }, [router]);

  return (
    <>
      <Head><title>ID check - Be With Me</title></Head>
      <main className="safe-area-all flex min-h-screen flex-col justify-center bg-ground">
        <div className="mx-auto w-full max-w-[430px] px-4">
          {signedOut ? (
            <>
              <h1 className="t-h1">Go back to the Be With Me app</h1>
              <p className="mt-3 text-body text-secondary">Your Earnings page there shows how the ID check went. You can close this page.</p>
              <Link href="/auth/login" className="q-btn q-btn-lg q-btn-quiet mt-6 w-full">Not using the app? Sign in</Link>
            </>
          ) : <p role="status" className="text-body text-secondary">Taking you back to your earnings</p>}
        </div>
      </main>
    </>
  );
}
