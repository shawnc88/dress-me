import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useEffect, useState, FormEvent } from 'react';
import { AuthField, AuthScreen, looksLikeEmail, reminderWaiting } from '@/components/auth/AuthScreen';
import { useAuthStore } from '@/store/authStore';
import { ApiError } from '@/utils/api';

export default function Login() {
  const router = useRouter();
  const creator = router.query.next === 'creator';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<{ email?: string; password?: string; form?: string }>({});
  const [loading, setLoading] = useState(false);
  const [reminder, setReminder] = useState(false);
  useEffect(() => { setReminder(reminderWaiting()); }, []);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const found: typeof errors = {};
    if (!looksLikeEmail(email)) found.email = 'Check the email address.';
    if (!password) found.password = 'Enter your password.';
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) { document.getElementById(first)?.focus(); return; }

    setLoading(true);
    try {
      // authStore owns identity: writes the store + localStorage snapshot,
      // and apiFetch gives login a hard timeout on a cold backend.
      await useAuthStore.getState().login(email.trim(), password);
      const user = useAuthStore.getState().user;

      if (user?.role === 'CREATOR' || user?.role === 'ADMIN') {
        router.push('/dashboard');
      } else if (creator) {
        router.push('/become-creator');
      } else {
        router.push('/');
      }
    } catch (err: any) {
      if (err?.code === 'ACCOUNT_CLOSED') return; // on the way to the page that says so
      setErrors({
        form: err instanceof ApiError && err.statusCode === 401
          ? "That email and password don't match."
          : err instanceof ApiError && err.statusCode < 500
            ? err.message
            : "Can't log in. Check your connection and try again.",
      });
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <Head><title>Log in - Be With Me</title></Head>
      <AuthScreen title="Log in" lead={reminder ? "Log in and we'll remind you about this show." : undefined}>
        <form onSubmit={handleSubmit} noValidate className="space-y-5">
          <AuthField id="email" label="Email" type="email" autoComplete="email" value={email} onChange={(v) => { setEmail(v); setErrors({}); }} error={errors.email} />
          <div>
            <AuthField id="password" label="Password" type="password" autoComplete="current-password" value={password} onChange={(v) => { setPassword(v); setErrors({}); }} error={errors.password} />
            <Link href="/auth/forgot-password" className="-mb-3 inline-flex min-h-[44px] items-center text-body font-semibold text-secondary">Forgot password?</Link>
          </div>

          {errors.form && <p role="alert" className="text-body text-live">{errors.form}</p>}

          <button type="submit" disabled={loading} aria-busy={loading || undefined} className="q-btn q-btn-gold q-btn-lg w-full">
            {loading ? 'Logging in' : 'Log in'}
          </button>
        </form>

        <p className="mt-3 text-center text-body text-secondary">
          New here?{' '}
          <Link href={creator ? '/auth/signup?next=creator' : '/auth/signup'} className="inline-flex min-h-[44px] items-center font-semibold text-primary">Sign up</Link>
        </p>
        <p className="mt-3 text-center text-[13px] leading-[18px] text-secondary">
          By continuing you agree to our{' '}
          <Link href="/terms" target="_blank" className="underline underline-offset-2 relative before:absolute before:-inset-x-1 before:-inset-y-3.5 before:content-['']">Terms of Use (EULA)</Link>{' '}
          and{' '}
          <Link href="/privacy" target="_blank" className="underline underline-offset-2 relative before:absolute before:-inset-x-1 before:-inset-y-3.5 before:content-['']">Privacy Policy</Link>.
        </p>
      </AuthScreen>
    </>
  );
}
