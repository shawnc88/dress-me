import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useEffect, useRef, useState } from 'react';
import { AuthScreen } from '@/components/auth/AuthScreen';
import { closedPass, forgetClosedPass } from '@/lib/closedAccount';
import { useAuthStore } from '@/store/authStore';
import { apiFetch } from '@/utils/api';

const Mail = () => <a href="mailto:support@bewithme.live" className="text-primary underline underline-offset-2">support@bewithme.live</a>;

/** All a person sees of an account that closed because its birth date is under 18. */
export default function Closed() {
  const router = useRouter();
  const [leaving, setLeaving] = useState(false);
  const [pass, setPass] = useState<string | null>(null);
  const [sure, setSure] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const [error, setError] = useState('');
  const next = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    setPass(closedPass());
    // Whoever is signed in on this browser now, here or in another tab, is not who this page is about.
    function leaveIfSignedIn() {
      if (!localStorage.getItem('token')) return;
      forgetClosedPass();
      setPass(null);
      setLeaving(true);
      useAuthStore.getState().hydrate();
      void router.replace('/');
    }
    leaveIfSignedIn();
    window.addEventListener('storage', leaveIfSignedIn);
    window.addEventListener('pageshow', leaveIfSignedIn);
    return () => {
      window.removeEventListener('storage', leaveIfSignedIn);
      window.removeEventListener('pageshow', leaveIfSignedIn);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // The button that was pressed is gone, so keep the keyboard's place.
  useEffect(() => { if (sure || deleted) next.current?.focus({ preventScroll: true }); }, [sure, deleted]);

  async function remove() {
    if (deleting) return;
    setDeleting(true);
    setError('');
    try {
      await apiFetch('/api/users/me', { method: 'DELETE', headers: { Authorization: `Bearer ${pass}` }, body: JSON.stringify({ confirm: 'DELETE' }) });
      forgetClosedPass();
      setDeleted(true);
    } catch (err: any) {
      if (err?.statusCode === 401) { forgetClosedPass(); setPass(null); setSure(false); setError('Too much time has passed. Log in again to delete the account.'); }
      else setError("Your account wasn't deleted. Check your connection and try again.");
    } finally {
      setDeleting(false);
    }
  }

  if (leaving) return null;

  if (deleted) {
    return (
      <>
        <Head><title>Account deleted - Be With Me</title></Head>
        <AuthScreen title="Your account is deleted">
          <p ref={next} tabIndex={-1} className="text-body text-secondary outline-none">Nobody can open it again, and that includes us.</p>
          <Link href="/" className="q-btn q-btn-lg q-btn-gold mt-5 w-full">OK</Link>
        </AuthScreen>
      </>
    );
  }

  return (
    <>
      <Head>
        <title>Account closed - Be With Me</title>
        <meta name="robots" content="noindex" />
      </Head>
      <AuthScreen title="This account is closed">
        <p className="text-body text-primary">Be With Me is for people 18 and over, and the birth date on this account is under 18.</p>
        <p className="pt-3 text-body text-secondary">
          Was the date wrong? Write to <Mail /> from the email on your account. A person will check it and can open the account again, with everything still in it.
        </p>
        <a href="mailto:support@bewithme.live?subject=My%20account%20is%20closed" className="q-btn q-btn-lg q-btn-gold mt-5 w-full">Email support</a>

        <p className="pt-7 text-body text-secondary">Nobody can see your profile now, and we won&apos;t charge your card again.</p>
        <p className="pt-3 text-body text-secondary">Paying through Apple? Only you can stop that. Open iPhone Settings, tap your name, then Subscriptions.</p>

        <h2 className="t-h2 pt-8 text-primary">Delete the account</h2>
        {error && <p role="alert" className="pt-2 text-body text-live">{error}</p>}
        {!pass ? (
          <>
            <p className="pt-2 text-body text-secondary">You can delete it for good. Log in first, and you&apos;ll come back to this page.</p>
            <Link href="/auth/login" className="q-btn q-btn-lg q-btn-quiet mt-4 w-full">Log in</Link>
          </>
        ) : sure ? (
          <>
            <p ref={next} tabIndex={-1} className="pt-2 text-body text-secondary outline-none">Delete it for good? Everything in it goes, any balance too, and it can&apos;t be undone.</p>
            <div className="mt-4 flex flex-wrap gap-2.5">
              <button type="button" onClick={() => setSure(false)} disabled={deleting} className="q-btn q-btn-lg q-btn-quiet flex-1">Keep it</button>
              <button type="button" onClick={remove} aria-busy={deleting || undefined} className="q-btn q-btn-lg q-btn-quiet flex-1 !text-live">{deleting ? 'Deleting' : 'Delete'}</button>
            </div>
          </>
        ) : (
          <>
            <p className="pt-2 text-body text-secondary">You can also delete it for good.</p>
            <button type="button" onClick={() => setSure(true)} className="q-btn q-btn-lg q-btn-quiet mt-4 w-full">Delete account</button>
          </>
        )}
      </AuthScreen>
    </>
  );
}
