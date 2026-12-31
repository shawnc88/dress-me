/**
 * /founding — the page a creator lands on after the DM or the ad.
 *
 * PUBLIC, no auth, SSR-safe (nothing touches window until an event handler
 * runs). `/become-creator` is a logged-in five-step wizard: a fine onboarding
 * surface and a useless acquisition surface. This page is the acquisition
 * surface.
 *
 * Rules it must never break:
 *   - No user counts, no "creators are making $X", no audience we don't have.
 *     The stage is empty; the offer is the ground floor and a human.
 *   - Every number on the page is arithmetic from server/src/utils/revenue.ts:
 *       1,000 threads  → threadsToCents(1000) = $4.76
 *       $19.99 on web  → creatorNetCents(1999,'STRIPE') = $15.29
 *   - No pricing table, no checkmark grid, no three-column feature row.
 */
import Head from 'next/head';
import { SeoGuideLinks } from '@/components/seo/SeoGuideLinks';
import { BackButton } from '@/components/ui/BackButton';
import Link from 'next/link';
import { useState } from 'react';
import { getAttribution, track } from '@/lib/analytics';
import { currencyAmount } from '@/lib/currency';
import { GIFT_HOLD_DAYS } from '@/lib/money';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const CALL_URL = process.env.NEXT_PUBLIC_FOUNDING_CALL_URL;
const APPLY_EMAIL = 'support@bewithme.live';

/** The whole page's numeric claim, in one place. */
const LEDGER = [
  { label: `Someone sends you a gift of ${currencyAmount(1000)}`, amount: '$4.76', note: `${currencyAmount(210)} is $1. Nothing is taken off a gift.` },
  { label: 'Someone buys a $19.99 membership on the web', amount: '$15.29', note: 'That is 80% of what arrives after the card fee.' },
];

const OFFER = [
  ['The same rate for twelve months', `80% of net on memberships, and ${currencyAmount(210)} to the dollar on gifts, from the day you start.`],
  ['Your face on the front page', 'We place founding creators there ourselves.'],
  ['We set your page up with you', 'A video call, and a show on the calendar before it ends.'],
  ["We're in your room on the first night", 'The first comment and the first gift come from us.'],
  ['No exclusivity, no contract', 'Keep every platform you already stream on.'],
];

const PROOF = [
  ['The app is out', 'Be With Me Live is on the App Store, and it works in any browser.'],
  ['A person pays you', `Gifts clear for ${GIFT_HOLD_DAYS} days. Then you ask, and we send it by Wise or Payoneer. The minimum is $10.`],
  ['There is no audience here yet', 'We are new. You bring the people who already watch you, and we bring the room and the payments.'],
];

const FIELDS = [
  { key: 'name', label: 'Your name', placeholder: 'Amira Haddad', mode: 'text' as const },
  { key: 'handle', label: 'Your handle', placeholder: '@amira.live', mode: 'text' as const },
  { key: 'platform', label: 'Where you stream now', placeholder: 'TikTok Live, Bigo, Twitch', mode: 'text' as const },
  { key: 'city', label: 'City and time zone', placeholder: 'Tunis, GMT+1', mode: 'text' as const },
  { key: 'what', label: 'What you stream', placeholder: 'Late-night talk and comedy', mode: 'text' as const },
  { key: 'contact', label: 'WhatsApp or Instagram', placeholder: 'Your number or @you', mode: 'text' as const },
];

type Form = Record<string, string>;

export default function Founding() {
  const [form, setForm] = useState<Form>({});
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'fallback'>('idle');
  const [error, setError] = useState('');

  function set(key: string, value: string) {
    setForm((f) => ({ ...f, [key]: value.slice(0, 160) }));
    setError('');
  }

  function applicationText(): string {
    const lines = FIELDS.map((f) => `${f.label}: ${form[f.key] || ''}`);
    const attr = getAttribution();
    if (attr) lines.push(`Attribution: ${JSON.stringify(attr)}`);
    return lines.join('\n');
  }

  const mailtoHref = `mailto:${APPLY_EMAIL}?subject=${encodeURIComponent('FOUNDING APPLICATION')}&body=${encodeURIComponent(applicationText())}`;

  async function submit() {
    // JS-side validation only — never `required` attributes (the WKWebView
    // bubble is unstyleable and reads as a crash).
    const missing = FIELDS.filter((f) => !(form[f.key] || '').trim()).map((f) => f.label);
    if (missing.length) { setError(`Still needed: ${missing.join(', ')}.`); return; }

    setState('sending');
    setError('');
    const answers = FIELDS.reduce<Form>((acc, f) => ({ ...acc, [f.key]: (form[f.key] || '').trim() }), {});
    const payload = {
      ...answers,
      subject: 'FOUNDING APPLICATION',
      attribution: getAttribution() || undefined,
    };
    // Keep the application on the device regardless — a lead is never lost to
    // a network error.
    try { localStorage.setItem('bwm_founding_application', JSON.stringify({ ...payload, ts: new Date().toISOString() })); } catch {}

    try {
      const res = await fetch(`${API_URL}/api/creators/founding-apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        track('founding_application', { platform: answers.platform });
        setState('sent');
        return;
      }
    } catch {}
    // The intake route isn't live yet — hand the application to the one rail
    // that always works rather than swallow it.
    track('founding_application', { platform: answers.platform, mode: 'email' });
    setState('fallback');
  }

  const book = CALL_URL && (
    <a href={CALL_URL} target="_blank" rel="noreferrer noopener" className="q-btn q-btn-lg q-btn-quiet w-full">Book 20 minutes with us</a>
  );

  return (
    <main className="min-h-screen bg-ground text-primary">
      <BackButton />
      <Head>
        <title>Founding creators - Be With Me</title>
        <meta name="description" content={`The first 25 creators on Be With Me keep 80% of net on memberships and the full rate on gifts for twelve months. A gift of ${currencyAmount(1000)} pays you $4.76.`} />
        <meta property="og:title" content="Founding creators on Be With Me" />
        <meta property="og:description" content={`A gift of ${currencyAmount(1000)} pays you $4.76.`} />
        <meta property="og:type" content="website" />
        <meta property="og:url" content="https://bewithme.live/founding" />
      </Head>

      <div className="mx-auto max-w-[560px] px-4 pt-16" style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 40px)' }}>
        <h1 className="t-h1 text-balance">Go live here, and keep the founding rate for a year</h1>
        <p className="mt-3 text-chat text-secondary">
          Be With Me is a live room where the people who already watch you can support you. We are looking for the first 25 creators.
        </p>

        <h2 className="t-h2 pb-1 pt-8">What you get paid</h2>
        <dl>
          {LEDGER.map((row) => (
            <div key={row.label} className="flex items-start gap-4 border-t border-hairline py-3.5 first:border-t-0">
              <dt className="min-w-0 flex-1">
                <span className="t-name block">{row.label}</span>
                <span className="block text-body text-secondary">{row.note}</span>
              </dt>
              <dd className="t-h2 flex-none tabular-nums text-[rgb(var(--acc-green))]">{row.amount}</dd>
            </div>
          ))}
        </dl>

        <Points title="What you get" items={OFFER} />
        <h2 className="t-h2 pt-8">What we ask</h2>
        <p className="mt-2 text-chat text-secondary">One scheduled show a week for four weeks, and one story or link in your bio for your own audience.</p>
        <Points title="Where things stand" items={PROOF} />

        <section id="apply" aria-label="Apply" className="pt-8">
          {state === 'sent' ? (
            <div role="status">
              <h2 className="t-h2">We have your application</h2>
              <p className="mt-2 pb-5 text-chat text-secondary">We watch one of your streams before every call, so give us a day.</p>
              {book}
            </div>
          ) : (
            <>
              <h2 className="t-h2">Apply</h2>
              <p className="mt-1.5 text-body text-secondary">Six fields. We watch one of your streams before the call.</p>
              <div className="mt-5 space-y-5">
                {FIELDS.map((f) => (
                  <div key={f.key}>
                    <label htmlFor={`f-${f.key}`} className="mb-2 block text-body font-semibold">{f.label}</label>
                    <input
                      id={`f-${f.key}`}
                      value={form[f.key] || ''}
                      onChange={(e) => set(f.key, e.target.value)}
                      placeholder={f.placeholder}
                      autoCapitalize={f.key === 'handle' || f.key === 'contact' ? 'none' : 'sentences'}
                      className="input-field"
                    />
                  </div>
                ))}
              </div>

              {error && <p role="alert" className="mt-4 text-body text-live">{error}</p>}
              {state === 'fallback' && (
                <div role="alert" className="mt-5">
                  <p className="text-body text-secondary">The form couldn&rsquo;t reach us. Your answers are saved on this phone, and you can email them instead.</p>
                  <a href={mailtoHref} className="q-btn q-btn-lg q-btn-quiet mt-3 w-full">Send it by email</a>
                </div>
              )}

              <button type="button" onClick={submit} disabled={state === 'sending'} aria-busy={state === 'sending' || undefined} className="q-btn q-btn-lg q-btn-gold mb-3 mt-6 w-full">
                {state === 'sending' ? 'Sending' : 'Send my application'}
              </button>
              {book}
            </>
          )}
        </section>

        <p className="mt-3 text-center text-body text-secondary">
          Already have an account?{' '}
          <Link href="/become-creator" className="inline-flex min-h-[44px] items-center font-semibold text-primary">Set up your page</Link>
        </p>
        <SeoGuideLinks />
      </div>
    </main>
  );
}

function Points({ title, items }: { title: string; items: string[][] }) {
  return (
    <section>
      <h2 className="t-h2 pb-1 pt-8">{title}</h2>
      <ul>
        {items.map(([name, body]) => (
          <li key={name} className="border-t border-hairline py-3.5 first:border-t-0">
            <p className="t-name">{name}</p>
            <p className="text-body text-secondary">{body}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
