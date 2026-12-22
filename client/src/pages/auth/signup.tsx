import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useEffect, useState, FormEvent } from 'react';
import { AuthField, AuthScreen, looksLikeEmail, reminderWaiting } from '@/components/auth/AuthScreen';
import { useAuthStore } from '@/store/authStore';
import { getAttribution, track } from '@/lib/analytics';
import { ApiError } from '@/utils/api';

type Errors = Partial<Record<'displayName' | 'username' | 'email' | 'password' | 'agree' | 'form', string>>;

export default function Signup() {
  const router = useRouter();
  const creator = router.query.next === 'creator';
  const [form, setForm] = useState({ displayName: '', username: '', email: '', password: '' });
  const [agreed, setAgreed] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [loading, setLoading] = useState(false);
  const [reminder, setReminder] = useState(false);
  useEffect(() => { setReminder(reminderWaiting()); }, []);

  function update(field: keyof typeof form, value: string) {
    setForm((prev) => ({ ...prev, [field]: value }));
    setErrors((prev) => ({ ...prev, [field]: undefined, form: undefined }));
  }

  function check(): Errors {
    const e: Errors = {};
    const username = form.username.trim();
    if (!form.displayName.trim()) e.displayName = 'Add your name.';
    if (username.length < 3) e.username = 'Use 3 letters or more.';
    else if (!/^[a-zA-Z0-9_]+$/.test(username)) e.username = 'Use only letters, numbers and underscores.';
    if (!looksLikeEmail(form.email)) e.email = 'Check the email address.';
    if (form.password.length < 8) e.password = 'Use 8 characters or more.';
    if (!agreed) e.agree = 'Agree to the terms to continue.';
    return e;
  }

  async function handleSubmit(ev: FormEvent) {
    ev.preventDefault();
    const found = check();
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) { document.getElementById(first)?.focus(); return; }

    setLoading(true);
    try {
      // authStore owns identity: writes the store + localStorage snapshot,
      // and apiFetch gives registration a hard timeout on a cold backend.
      await useAuthStore.getState().register({
        email: form.email.trim(),
        username: form.username.trim(),
        displayName: form.displayName.trim(),
        password: form.password,
        // First-touch UTM/referrer/invite: how we know which creator converts.
        attribution: getAttribution() || undefined,
      });
      track('signup');
      // Came from the creator pitch: go straight to creator setup instead of
      // the viewer onboarding, which dropped that intent.
      router.push(creator ? '/become-creator' : '/onboarding');
    } catch (err: any) {
      setErrors({
        form: err instanceof ApiError && err.statusCode === 409
          ? 'That email or username is taken. Try another, or log in.'
          : err instanceof ApiError && err.statusCode < 500
            ? err.message
            : "Your account wasn't made. Check your connection and try again.",
      });
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <Head><title>Sign up - Be With Me</title></Head>
      <AuthScreen title="Create your account" lead={reminder ? "Sign up and we'll remind you about this show." : undefined}>
        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          <AuthField id="displayName" label="Name" autoComplete="name" maxLength={50} value={form.displayName} onChange={(v) => update('displayName', v)} error={errors.displayName} />
          <AuthField id="username" label="Username" autoComplete="username" maxLength={30} value={form.username} onChange={(v) => update('username', v)} error={errors.username} />
          <AuthField id="email" label="Email" type="email" autoComplete="email" value={form.email} onChange={(v) => update('email', v)} error={errors.email} />
          <AuthField id="password" label="Password" type="password" autoComplete="new-password" hint="8 characters or more" value={form.password} onChange={(v) => update('password', v)} error={errors.password} />

          {/* Terms agreement: required before registering (App Store Guideline 1.2) */}
          <div>
            <div className="flex items-start">
              <label htmlFor="agree" className="-ml-2.5 flex h-11 w-11 flex-none cursor-pointer items-center justify-center">
                <input
                  id="agree"
                  type="checkbox"
                  checked={agreed}
                  onChange={(e) => { setAgreed(e.target.checked); setErrors((p) => ({ ...p, agree: undefined })); }}
                  aria-invalid={errors.agree ? true : undefined}
                  aria-describedby={errors.agree ? 'agree-text agree-error' : 'agree-text'}
                  aria-label="I agree to the terms"
                  className="h-[22px] w-[22px] accent-[#F5C044]"
                />
              </label>
              <p id="agree-text" className="min-w-0 flex-1 pt-3 text-body text-secondary">
                I agree to the{' '}
                <Link href="/terms" target="_blank" className="text-primary underline underline-offset-2 relative before:absolute before:-inset-x-1 before:-inset-y-3.5 before:content-['']">Terms of Use (EULA)</Link>{' '}
                and{' '}
                <Link href="/privacy" target="_blank" className="text-primary underline underline-offset-2 relative before:absolute before:-inset-x-1 before:-inset-y-3.5 before:content-['']">Privacy Policy</Link>.
                There is zero tolerance for objectionable content or abusive behavior, and I can report or block anyone at any time.
              </p>
            </div>
            {errors.agree && <p id="agree-error" role="alert" className="mt-1.5 text-body text-live">{errors.agree}</p>}
          </div>

          {errors.form && <p role="alert" className="text-body text-live">{errors.form}</p>}

          <button type="submit" disabled={loading} aria-busy={loading || undefined} className="q-btn q-btn-gold q-btn-lg w-full">
            {loading ? 'Signing up' : 'Sign up'}
          </button>
        </form>

        <p className="mt-3 text-center text-body text-secondary">
          Have an account?{' '}
          <Link href={creator ? '/auth/login?next=creator' : '/auth/login'} className="inline-flex min-h-[44px] items-center font-semibold text-primary">Log in</Link>
        </p>
      </AuthScreen>
    </>
  );
}
