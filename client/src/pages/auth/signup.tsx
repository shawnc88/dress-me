import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useEffect, useRef, useState, FormEvent } from 'react';
import { AuthField, AuthScreen, looksLikeEmail, reminderWaiting } from '@/components/auth/AuthScreen';
import { useAuthStore } from '@/store/authStore';
import { getAttribution, track } from '@/lib/analytics';
import { ApiError } from '@/utils/api';
import { BirthDateFields, NOTHING_TYPED } from '@/components/age/BirthDateFields';
import { GlassBottomSheet } from '@/components/ui/GlassBottomSheet';
import { ADULT_AGE, MONTHS, ageOf, birthDateBody, isLikelySlip, readBirthDate, rememberUnder18, saidUnder18, type BirthDate } from '@/lib/birthDate';

type Errors = Partial<Record<'displayName' | 'username' | 'email' | 'password' | 'birthday' | 'agree' | 'form', string>>;

export default function Signup() {
  const router = useRouter();
  const creator = router.query.next === 'creator';
  const [form, setForm] = useState({ displayName: '', username: '', email: '', password: '' });
  const [birthday, setBirthday] = useState(NOTHING_TYPED);
  const [checking, setChecking] = useState<BirthDate | null>(null); // an unlikely or too young date, being checked with them
  const [tooYoung, setTooYoung] = useState(false);
  const month = useRef<HTMLSelectElement>(null);
  const told = useRef<HTMLParagraphElement>(null);
  const [agreed, setAgreed] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [loading, setLoading] = useState(false);
  const [reminder, setReminder] = useState(false);
  useEffect(() => { setReminder(reminderWaiting()); setTooYoung(saidUnder18()); }, []);
  useEffect(() => { if (tooYoung) told.current?.focus({ preventScroll: true }); }, [tooYoung]);

  const read = readBirthDate(birthday.month, birthday.day, birthday.year);
  const age = 'date' in read && birthday.year.length === 4 ? ageOf(read.date) : null;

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
    if ('problem' in read) e.birthday = read.problem;
    if (!agreed) e.agree = 'Agree to the terms to continue.';
    return e;
  }

  async function handleSubmit(ev: FormEvent) {
    ev.preventDefault();
    const found = check();
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) { (first === 'birthday' ? month.current : document.getElementById(first))?.focus(); return; }
    if (!('date' in read)) return;
    const years = ageOf(read.date);
    if (years < ADULT_AGE || isLikelySlip(years)) {
      (document.activeElement as HTMLElement | null)?.blur();
      setChecking(read.date);
    } else void create(read.date);
  }

  function confirmDate() {
    if (!checking) return;
    if (ageOf(checking) < ADULT_AGE) refuse();
    else { setChecking(null); void create(checking); }
  }

  /** No account, and nothing sent. The date is dropped here too. */
  function refuse() {
    rememberUnder18();
    setChecking(null);
    setBirthday(NOTHING_TYPED);
    setTooYoung(true);
  }

  async function create(date: BirthDate) {
    if (saidUnder18()) { refuse(); return; } // said so in another tab

    setLoading(true);
    try {
      // authStore owns identity: writes the store + localStorage snapshot,
      // and apiFetch gives registration a hard timeout on a cold backend.
      await useAuthStore.getState().register({
        email: form.email.trim(),
        username: form.username.trim(),
        displayName: form.displayName.trim(),
        password: form.password,
        birthDate: birthDateBody(date),
        // First-touch UTM/referrer/invite: how we know which creator converts.
        attribution: getAttribution() || undefined,
      });
      track('signup');
      // Came from the creator pitch: go straight to creator setup instead of
      // the viewer onboarding, which dropped that intent.
      router.push(creator ? '/become-creator' : '/onboarding');
    } catch (err: any) {
      if (err?.code === 'UNDER_18') { refuse(); return; }
      if (err?.code === 'BIRTH_DATE_INVALID') { setErrors({ birthday: err.message }); month.current?.focus(); return; }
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

  if (tooYoung) {
    return (
      <>
        <Head><title>Sign up - Be With Me</title></Head>
        <AuthScreen title="Be With Me is for people 18 and over">
          <p ref={told} tabIndex={-1} className="text-body text-secondary outline-none">Thank you for telling us. We didn&apos;t make an account or keep your details. You&apos;re welcome to join when you&apos;re 18.</p>
          <p className="pt-3 text-body text-secondary">Was the date a mistake? Write to support@bewithme.live and a person will help you.</p>
          <div className="mt-5 flex flex-wrap gap-2.5">
            <a href="mailto:support@bewithme.live" className="q-btn q-btn-lg q-btn-quiet flex-1">Email support</a>
            <Link href="/" className="q-btn q-btn-lg q-btn-gold flex-1">OK</Link>
          </div>
        </AuthScreen>
      </>
    );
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

          <fieldset>
            <legend className="mb-1 block text-body font-semibold text-primary">Birthday</legend>
            <p className="mb-2.5 text-body text-secondary">We ask because of our age rules. Nobody else sees it, and no ID is needed.</p>
            <BirthDateFields
              value={birthday}
              onChange={(v) => { setBirthday(v); setErrors((p) => ({ ...p, birthday: undefined, form: undefined })); }}
              errorId={errors.birthday ? 'birthday-error' : undefined}
              firstRef={month}
            />
            {errors.birthday
              ? <p id="birthday-error" role="alert" className="mt-1.5 text-body text-live">{errors.birthday}</p>
              : age !== null && <p role="status" className="mt-1.5 text-body text-secondary">That makes you {age}.{isLikelySlip(age) ? ' Check the year.' : ''}</p>}
          </fieldset>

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
      <GlassBottomSheet open={!!checking} onClose={() => setChecking(null)} title={checking && isLikelySlip(ageOf(checking)) ? 'Check the year' : 'Is this right?'} maxHeight="86vh">
        {checking && (
          <>
            <p className="t-h1 break-words py-2 text-primary">{MONTHS[checking.month - 1]} {checking.day}, {checking.year}</p>
            <p className="text-body text-primary">That makes you {ageOf(checking)}.</p>
            <div className="mt-5 flex flex-wrap gap-2.5">
              <button type="button" onClick={confirmDate} className="q-btn q-btn-lg q-btn-quiet flex-1">Yes, that&apos;s right</button>
              <button type="button" onClick={() => setChecking(null)} className="q-btn q-btn-lg q-btn-gold flex-1">Change it</button>
            </div>
          </>
        )}
      </GlassBottomSheet>
    </>
  );
}
