import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useState, useEffect, useRef, ChangeEvent } from 'react';
import { Camera, ChevronLeft } from 'lucide-react';
import { SwitchRow } from '@/components/creator/ScheduleEditor';
import { EmptyLine } from '@/components/ui/EmptyLine';
import { goBack } from '@/lib/back';
import { CATEGORIES } from '@/lib/categories';
import { currencyAmount } from '@/lib/currency';
import { creatorUsd } from '@/lib/money';
import { useAuthStore } from '@/store/authStore';
import { apiFetch } from '@/utils/api';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

/** 0: what this is. 1: your page. 2: memberships. 3: done. */
type Step = 0 | 1 | 2 | 3;

export default function BecomeCreator() {
  const router = useRouter();
  const [step, setStep] = useState<Step>(0);
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<any>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'loggedOut' | 'failed'>('loading');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);

  // Profile fields
  const [bio, setBio] = useState('');
  const [category, setCategory] = useState('general');
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [avatarError, setAvatarError] = useState('');
  const avatarRef = useRef<HTMLInputElement>(null);

  // Tier setup
  const [premiumEnabled, setPremiumEnabled] = useState(true);
  const [eliteEnabled, setEliteEnabled] = useState(false);
  const [premiumPrice, setPremiumPrice] = useState('9.99');
  const [elitePrice, setElitePrice] = useState('29.99');

  function load() {
    const t = localStorage.getItem('token');
    // A logged-out visitor is almost always someone who tapped an ad or a DM
    // link. Bouncing them to /auth/login loses them; show the pitch instead.
    if (!t) { setState('loggedOut'); return; }
    setToken(t);
    setState('loading');
    apiFetch('/api/auth/me')
      .then((data) => {
        // Existing creators go to their dashboard
        if (data.user.role === 'CREATOR' || data.user.role === 'ADMIN') { router.replace('/dashboard'); return; }
        setUser(data.user);
        if (data.user.bio) setBio(data.user.bio);
        if (data.user.avatarUrl) setAvatarPreview(data.user.avatarUrl);
        setState('ready');
      })
      .catch((err) => { if (err?.statusCode === 401 || err?.statusCode === 403) router.push('/auth/login'); else setState('failed'); });
  }
  useEffect(load, []); // eslint-disable-line react-hooks/exhaustive-deps

  function go(to: Step) {
    setError('');
    setStep(to);
    window.scrollTo(0, 0);
    requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }));
  }

  function handleAvatarSelect(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) { setAvatarError('That photo is too large. Pick one under 5 MB.'); return; }
    setAvatarError('');
    setAvatarFile(f);
    const reader = new FileReader();
    reader.onloadend = () => setAvatarPreview(reader.result as string);
    reader.readAsDataURL(f);
  }

  const cents = (v: string) => Math.round(parseFloat(v) * 100);
  const badPrice = (on: boolean, v: string) => on && !(cents(v) >= 99 && cents(v) <= 99999);

  async function handleComplete() {
    if (!token || submitting) return;
    if (badPrice(premiumEnabled, premiumPrice) || badPrice(eliteEnabled, elitePrice)) {
      setError('Pick prices from $0.99 to $999.99.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      // Upload avatar if new one selected
      if (avatarFile) {
        const formData = new FormData();
        formData.append('avatar', avatarFile);
        await fetch(`${API_URL}/api/users/avatar`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
          body: formData,
        });
      }

      // Complete onboarding
      const onboardData = await apiFetch('/api/creators/onboard', {
        method: 'POST',
        body: JSON.stringify({
          bio,
          category,
          tierBasicPrice: 0,
          tierPremiumPrice: premiumEnabled ? cents(premiumPrice) : 0,
          tierElitePrice: eliteEnabled ? cents(elitePrice) : 0,
        }),
      });

      // Store the new CREATOR-role token + refresh identity through the
      // authStore so the store and the localStorage snapshot stay in sync.
      if (onboardData.token) useAuthStore.getState().setToken(onboardData.token);
      await useAuthStore.getState().fetchMe();
      go(3);
    } catch (err: any) {
      setError(err?.statusCode && err.statusCode < 500 ? err.message : "Your page wasn't set up. Check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  }

  const back = (onPress: () => void) => (
    <button type="button" onClick={onPress} aria-label="Back" className="top-action -ml-2.5 flex-none">
      <ChevronLeft className="h-[26px] w-[26px]" strokeWidth={1.9} />
    </button>
  );
  const page = 'mx-auto flex min-h-[100dvh] max-w-[430px] flex-col bg-ground px-4 text-primary';
  const pad = { paddingTop: 'calc(env(safe-area-inset-top, 0px) + 7px)', paddingBottom: 'max(16px, env(safe-area-inset-bottom, 0px))' };
  const foot = 'sticky bottom-0 -mx-4 mt-auto bg-ground px-4 pt-4';
  const footPad = { paddingBottom: 'max(16px, env(safe-area-inset-bottom, 0px))', marginBottom: 'calc(-1 * max(16px, env(safe-area-inset-bottom, 0px)))' };

  // ─── Logged out: the public pitch, not a login wall ───
  if (state === 'loggedOut') {
    return (
      <main className={page} style={pad}>
        <Head>
          <title>Stream on Be With Me · Founding 25</title>
          <meta name="description" content={`Set up a live room where the people who already watch you can pay you. A gift of ${currencyAmount(1000)} pays you ${creatorUsd(1000)}.`} />
        </Head>
        <div>{back(() => goBack('/'))}</div>
        <h1 className="t-moment !text-[56px] !leading-[50px] pt-8">Your room, your people, paid in the room.</h1>
        <p className="mt-6 text-chat text-secondary">
          The first 25 creators keep 80% of net on memberships and the full rate on gifts, locked for twelve months. A gift of {currencyAmount(1000)} pays you {creatorUsd(1000)}.
        </p>
        <Link href="/founding" className="mt-3 flex min-h-[44px] items-center text-chat font-semibold underline underline-offset-4">Read the founding offer</Link>
        <div className={foot} style={footPad}>
          <Link href="/auth/signup?next=creator" className="q-btn q-btn-gold q-btn-lg w-full">Make an account</Link>
          <Link href="/auth/login?next=creator" className="q-btn q-btn-quiet q-btn-lg mt-2.5 w-full">Log in</Link>
        </div>
      </main>
    );
  }

  const title = <Head><title>Become a creator - Be With Me</title></Head>;
  if (state === 'loading') return <main className={page} style={pad} role="status" aria-label="Loading">{title}</main>;
  if (state === 'failed') {
    return (
      <main className={page} style={pad}>
        {title}
        <div>{back(() => goBack('/'))}</div>
        <EmptyLine title="Can't reach Be With Me" detail="Check your connection and try again." action={{ label: 'Try again', onClick: load, gold: true }} />
      </main>
    );
  }

  return (
    <main className={page} style={pad}>
      {title}
      {step < 3 && (
        <div className="flex items-center justify-between">
          {back(() => (step === 0 ? goBack('/') : go((step - 1) as Step)))}
          {step > 0 && <p className="text-body text-secondary">Step {step} of 2</p>}
        </div>
      )}

      {step === 0 && (
        <>
          <h1 ref={heading} tabIndex={-1} className="t-h1 pt-6 outline-none">Become a creator</h1>
          <p className="mt-2 text-chat text-secondary">Two steps. You can change everything later.</p>
          <ol className="mt-7">
            {[
              ['Your page', 'A photo, a line about you, and what you do.'],
              ['Memberships', 'What people can pay you each month, if you want that.'],
              ['Your first show', 'Pick a night, then send people the link.'],
            ].map(([t, d], i) => (
              <li key={t} className="flex gap-4 border-t border-hairline py-4 first:border-t-0">
                <span aria-hidden className="t-h2 w-5 flex-none tabular-nums text-secondary">{i + 1}</span>
                <span><span className="t-name block">{t}</span><span className="block text-body text-secondary">{d}</span></span>
              </li>
            ))}
          </ol>
          <div className={foot} style={footPad}><button type="button" onClick={() => go(1)} className="q-btn q-btn-gold q-btn-lg w-full">Start</button></div>
        </>
      )}

      {step === 1 && (
        <>
          <h1 ref={heading} tabIndex={-1} className="t-h1 pt-6 outline-none">Your page</h1>
          <button type="button" onClick={() => avatarRef.current?.click()} className="mt-6 flex items-center gap-4 text-left active:opacity-60">
            <span className="flex h-[84px] w-[84px] flex-none items-center justify-center overflow-hidden rounded-full bg-ink-800">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {avatarPreview ? <img src={avatarPreview} alt="" className="h-full w-full object-cover" /> : <Camera aria-hidden className="h-7 w-7" strokeWidth={1.7} />}
            </span>
            <span className="min-w-0">
              <span className="t-name block break-words">{user?.displayName}</span>
              <span className="block text-body text-secondary">{avatarPreview ? 'Change photo' : 'Add a photo'}</span>
            </span>
          </button>
          <input ref={avatarRef} type="file" accept="image/jpeg,image/png,image/webp" onChange={handleAvatarSelect} className="hidden" aria-label="Photo" tabIndex={-1} />
          {avatarError && <p role="alert" className="pt-2 text-body text-live">{avatarError}</p>}

          <label htmlFor="bio" className="t-name block pb-2 pt-7">About you</label>
          <textarea id="bio" value={bio} onChange={(e) => setBio(e.target.value)} maxLength={160} rows={3} placeholder="What do people come to you for?" className="input-field resize-none" />

          <fieldset className="mt-7 pb-6">
            <legend className="t-name pb-2.5">What you do</legend>
            <div className="flex flex-wrap gap-2">
              {CATEGORIES.map((c) => (
                <button key={c.id} type="button" aria-pressed={category === c.id} onClick={() => setCategory(c.id)}
                  className={`min-h-[44px] rounded-full px-4 text-body font-medium active:opacity-60 ${category === c.id ? 'bg-[rgb(var(--fg))] text-ground' : 'bg-ink-900'}`}>
                  {c.label}
                </button>
              ))}
            </div>
          </fieldset>
          <div className={foot} style={footPad}><button type="button" onClick={() => go(2)} className="q-btn q-btn-gold q-btn-lg w-full">Next</button></div>
        </>
      )}

      {step === 2 && (
        <>
          <h1 ref={heading} tabIndex={-1} className="t-h1 pt-6 outline-none">Memberships</h1>
          <p className="mt-2 text-chat text-secondary">Following you and watching your shows is free. A membership is for people who want to pay you every month.</p>
          <div className="mt-5 divide-y divide-[var(--border-hairline)]">
            <Tier name="Premium" detail="For your regulars." on={premiumEnabled} onToggle={() => setPremiumEnabled(!premiumEnabled)} price={premiumPrice} onPrice={(v) => { setPremiumPrice(v); setError(''); }} bad={!!error && badPrice(premiumEnabled, premiumPrice)} />
            <Tier name="Elite" detail="For the few who want the most from you." on={eliteEnabled} onToggle={() => setEliteEnabled(!eliteEnabled)} price={elitePrice} onPrice={(v) => { setElitePrice(v); setError(''); }} bad={!!error && badPrice(eliteEnabled, elitePrice)} />
          </div>
          <div className={foot} style={footPad}>
            {error && <p id="setup-error" role="alert" className="pb-3 text-body text-live">{error}</p>}
            <button type="button" onClick={handleComplete} aria-busy={submitting || undefined} className="q-btn q-btn-gold q-btn-lg w-full">{submitting ? 'Setting up your page' : 'Finish'}</button>
          </div>
        </>
      )}

      {step === 3 && (
        <>
          <h1 ref={heading} tabIndex={-1} className="t-h1 pt-[16vh] outline-none">Your page is ready</h1>
          <p className="mt-3 text-chat text-secondary">People come when they know the time. Pick a night for your first show, then send them the link.</p>
          <div className={foot} style={footPad}>
            <button type="button" onClick={() => router.push('/dashboard/go-live?schedule=1')} className="q-btn q-btn-gold q-btn-lg w-full">Pick a night</button>
            <button type="button" onClick={() => router.push('/dashboard/go-live')} className="q-btn q-btn-quiet q-btn-lg mt-2.5 w-full">Go live now</button>
            <button type="button" onClick={() => router.push('/profile')} className="mt-1 min-h-[48px] w-full text-body font-semibold text-secondary">See my page</button>
          </div>
        </>
      )}
    </main>
  );
}

function Tier({ name, detail, on, onToggle, price, onPrice, bad }: {
  name: string; detail: string; on: boolean; onToggle: () => void; price: string; onPrice: (v: string) => void; bad: boolean;
}) {
  const id = `price-${name}`;
  return (
    <div className="py-2">
      <SwitchRow title={name} detail={detail} on={on} onToggle={onToggle} />
      {on && (
        <div className="pb-3">
          <label htmlFor={id} className="block pb-2 text-body text-secondary">Dollars a month</label>
          <input id={id} type="text" inputMode="decimal" value={price} onChange={(e) => onPrice(e.target.value.replace(/[^\d.]/g, ''))}
            aria-invalid={bad || undefined} aria-describedby={bad ? 'setup-error' : undefined} className="input-field tabular-nums" />
        </div>
      )}
    </div>
  );
}
