import Head from 'next/head';
import Link from 'next/link';
import { useState, FormEvent } from 'react';
import { AuthField, AuthScreen, looksLikeEmail } from '@/components/auth/AuthScreen';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export default function ForgotPassword() {
  const [email, setEmail] = useState('');
  const [fieldError, setFieldError] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (!looksLikeEmail(email)) { setFieldError('Check the email address.'); document.getElementById('email')?.focus(); return; }
    setLoading(true);
    try {
      const res = await fetch(`${API_URL}/api/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim() }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) { setError(data?.error?.message || "The link wasn't sent. Try again."); return; }
      setSent(true);
    } catch {
      setError("The link wasn't sent. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <Head><title>Forgot password - Be With Me</title></Head>
      {sent ? (
        <AuthScreen title="Check your email" back="/auth/login" lead={<>If <span className="break-words text-primary">{email.trim()}</span> has an account, a link to set a new password is on its way. It works for 1 hour.</>}>
          <p className="text-body text-secondary">Nothing there? Look in spam, or try again in a few minutes.</p>
          <Link href="/auth/login" className="q-btn q-btn-quiet mt-5">Back to log in</Link>
        </AuthScreen>
      ) : (
        <AuthScreen title="Forgot password" back="/auth/login" lead="We'll email you a link to set a new one.">
          <form onSubmit={handleSubmit} noValidate className="space-y-5">
            <AuthField id="email" label="Email" type="email" autoComplete="email" value={email} onChange={(v) => { setEmail(v); setFieldError(''); setError(''); }} error={fieldError} />
            {error && <p role="alert" className="text-body text-live">{error}</p>}
            <button type="submit" disabled={loading} aria-busy={loading || undefined} className="q-btn q-btn-gold q-btn-lg w-full">
              {loading ? 'Sending' : 'Send link'}
            </button>
          </form>
        </AuthScreen>
      )}
    </>
  );
}
