import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useState, FormEvent } from 'react';
import { AuthField, AuthScreen } from '@/components/auth/AuthScreen';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export default function ResetPassword() {
  const router = useRouter();
  const token = typeof router.query.token === 'string' ? router.query.token : '';

  const [password, setPassword] = useState('');
  const [fieldError, setFieldError] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (password.length < 8) { setFieldError('Use 8 characters or more.'); document.getElementById('password')?.focus(); return; }

    setLoading(true);
    try {
      const res = await fetch(`${API_URL}/api/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) { setError(data?.error?.message || "Your password didn't change. Try again."); return; }
      setDone(true);
    } catch {
      setError("Your password didn't change. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }

  // Opened without the code from the email: nothing to fill in here.
  const broken = router.isReady && !token;

  return (
    <>
      <Head><title>New password - Be With Me</title></Head>
      {done ? (
        <AuthScreen title="Password changed" back="/auth/login" lead="Log in with your new password.">
          <Link href="/auth/login" className="q-btn q-btn-gold q-btn-lg w-full">Log in</Link>
        </AuthScreen>
      ) : broken ? (
        <AuthScreen title="This link doesn't work" back="/auth/login" lead="Open the link in your email again, or get a new one.">
          <Link href="/auth/forgot-password" className="q-btn q-btn-gold q-btn-lg w-full">Get a new link</Link>
        </AuthScreen>
      ) : (
        <AuthScreen title="New password" back="/auth/login">
          <form onSubmit={handleSubmit} noValidate className="space-y-5">
            <AuthField id="password" label="New password" type="password" autoComplete="new-password" hint="8 characters or more" value={password} onChange={(v) => { setPassword(v); setFieldError(''); setError(''); }} error={fieldError} />
            {error && (
              <div role="alert">
                <p className="text-body text-live">{error}</p>
                <Link href="/auth/forgot-password" className="inline-flex min-h-[44px] items-center text-body font-semibold text-primary">Get a new link</Link>
              </div>
            )}
            <button type="submit" disabled={loading || !token} aria-busy={loading || undefined} className="q-btn q-btn-gold q-btn-lg w-full">
              {loading ? 'Saving' : 'Save password'}
            </button>
          </form>
        </AuthScreen>
      )}
    </>
  );
}
