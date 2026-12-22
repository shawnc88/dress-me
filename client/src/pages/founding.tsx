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
 *       1,000 Threads  → threadsToCents(1000) = $4.76
 *       $19.99 on web  → creatorNetCents(1999,'STRIPE') = $15.29
 *   - No pricing table, no checkmark grid, no three-column feature row.
 */
import Head from 'next/head';
import { BackButton } from '@/components/ui/BackButton';
import Link from 'next/link';
import { useState } from 'react';
import { getAttribution, track } from '@/lib/analytics';
import { GIFT_HOLD_DAYS } from '@/lib/money';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const CALL_URL = process.env.NEXT_PUBLIC_FOUNDING_CALL_URL;
const APPLY_EMAIL = 'support@bewithme.live';

/** The whole page's numeric claim, in one place. */
const LEDGER = [
  {
    label: 'A fan sends you a 1,000-coin gift',
    amount: '$4.76',
    note: '210 coins = $1. No cut at gift time, no fee skimmed off the top.',
  },
  {
    label: 'A fan buys a $19.99 membership on the web',
    amount: '$15.29',
    note: '80% of what actually lands after the card fee — not 80% of a sticker price.',
  },
  {
    label: 'Your rate, written down',
    amount: '210 : $1',
    note: 'The same headline rate as the big platforms. Locked for twelve months.',
  },
];

const OFFER = [
  ['80% of net on memberships, the full 210 rate on gifts', 'Locked for twelve months from the day you start.'],
  ['A featured slot on the front door', 'The featured shelf is already shipped. A founding slot is yours.'],
  ['White-glove setup', 'A video call where we build your room together — and a show on the calendar before the call ends.'],
  ["I'm in your room on night one", 'First comment, first gift, your joiners named out loud.'],
  ['No exclusivity, no contract', 'Keep every platform you already stream on. Nothing here asks you to leave.'],
];

const PROOF = [
  ['The app is live', 'Be With Me Live is on the App Store, and the web app runs everywhere else. Eight submissions to get there.'],
  ['The front door has a shelf', 'Featured creators are placed by hand from the admin shelf — a real surface, not a promise.'],
  ['A human pays you', `Payouts are sent by hand via Wise or Payoneer. Gifts clear for ${GIFT_HOLD_DAYS} days first, then you request and a person sends it. $10 minimum, waived for founding creators.`],
];

const FIELDS = [
  { key: 'name', label: 'Your name', placeholder: 'Amira Haddad', mode: 'text' as const },
  { key: 'handle', label: 'Your handle', placeholder: '@amira.live', mode: 'text' as const },
  { key: 'platform', label: 'Where you stream now', placeholder: 'TikTok Live, Bigo, Twitch…', mode: 'text' as const },
  { key: 'city', label: 'City + timezone', placeholder: 'Tunis · GMT+1', mode: 'text' as const },
  { key: 'what', label: 'What you stream', placeholder: 'Late-night talk and comedy', mode: 'text' as const },
  { key: 'contact', label: 'WhatsApp or Instagram', placeholder: 'wa.me/… or @you', mode: 'text' as const },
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

  return (
    <div className="dark min-h-screen bg-ink-950 text-white">
      <BackButton />
      <Head>
        <title>Founding 25 · Be With Me Live</title>
        <meta
          name="description"
          content="The first 25 creators on Be With Me keep 80% of net on memberships and the full 210-coin rate on gifts, locked 12 months. A 1,000-coin gift pays you $4.76."
        />
        <meta property="og:title" content="Founding 25 · Be With Me Live" />
        <meta property="og:description" content="A 1,000-coin gift pays you $4.76. Every time." />
        <meta property="og:type" content="website" />
        <meta property="og:url" content="https://bewithme.live/founding" />
      </Head>

      {/* ─── HERO — the thesis is the arithmetic, not a stock video ─── */}
      <header className="relative overflow-hidden px-5 pt-14 pb-10">
        <div
          className="pointer-events-none absolute -top-40 left-1/2 h-[520px] w-[520px] -translate-x-1/2 rounded-full blur-3xl"
          style={{ background: 'radial-gradient(circle, rgba(245,192,68,0.16), transparent 70%)' }}
          aria-hidden
        />
        <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-gold-400/60 to-transparent" aria-hidden />

        <div className="relative mx-auto max-w-[560px]">
          <p className="text-[11px] font-semibold uppercase tracking-[0.34em] text-gold-400">Founding 25</p>

          <h1 className="mt-4 font-display text-[40px] font-extrabold leading-[0.98] tracking-tight sm:text-[52px]">
            A 1,000-coin gift
            <br />
            pays you{' '}
            <span className="text-accent-green" style={{ textShadow: '0 0 36px rgba(61,224,122,0.35)' }}>
              $4.76
            </span>
            .
            <br />
            Every time.
          </h1>

          <p className="mt-5 text-[15px] leading-relaxed text-secondary">
            Be With Me Live is a live room where the people who already watch you can actually pay you. The first
            25 creators here keep <span className="font-semibold text-white">80% of net on memberships</span> and the
            full coin rate on gifts — locked for twelve months.
          </p>

          <div className="mt-7 flex flex-wrap gap-2.5">
            <a href="#apply" className="btn-couture flex min-h-[48px] items-center justify-center !px-6 !py-3 text-sm">
              Apply for a founding slot
            </a>
            {CALL_URL && (
              <a
                href={CALL_URL}
                target="_blank"
                rel="noreferrer noopener"
                className="btn-couture-ghost flex min-h-[48px] items-center justify-center !px-6 !py-3 text-sm"
              >
                Or book 20 minutes
              </a>
            )}
          </div>
        </div>
      </header>

      {/* ─── THE LEDGER — the signature element, and the only numbers here ─── */}
      <section aria-label="What you keep" className="px-5 pb-12">
        <div className="mx-auto max-w-[560px]">
          <div className="relative overflow-hidden rounded-3xl border border-gold-400/25 bg-white/[0.03] px-5 py-6">
            <div className="pointer-events-none absolute inset-x-8 top-0 h-px bg-gradient-to-r from-transparent via-gold-400/60 to-transparent" aria-hidden />
            <p className="text-[11px] font-semibold uppercase tracking-[0.28em] text-tertiary">What lands in your pocket</p>

            <dl className="mt-5 space-y-5">
              {LEDGER.map((row) => (
                <div key={row.label}>
                  <div className="flex items-end gap-2.5">
                    <dt className="max-w-[60%] text-[15px] font-medium leading-snug text-primary">{row.label}</dt>
                    <span className="mb-1.5 min-w-[12px] flex-1 border-b border-dashed border-white/15" aria-hidden />
                    <dd className="shrink-0 font-display text-[26px] font-extrabold leading-none tracking-tight text-accent-green">
                      {row.amount}
                    </dd>
                  </div>
                  <p className="mt-1.5 text-[13px] leading-snug text-tertiary">{row.note}</p>
                </div>
              ))}
            </dl>
          </div>
        </div>
      </section>

      {/* ─── THE OFFER ─── */}
      <section aria-label="The founding offer" className="px-5 pb-12">
        <div className="mx-auto max-w-[560px]">
          <h2 className="font-display text-[28px] font-extrabold tracking-tight">What a founding slot is</h2>
          <ul className="mt-5 space-y-5 border-l border-gold-400/30 pl-5">
            {OFFER.map(([title, body]) => (
              <li key={title} className="relative">
                <span className="absolute -left-[23px] top-[7px] h-1.5 w-1.5 rounded-full bg-gold-400" aria-hidden />
                <p className="text-[15px] font-bold leading-snug text-white">{title}</p>
                <p className="mt-1 text-[13px] leading-relaxed text-secondary">{body}</p>
              </li>
            ))}
          </ul>

          <div className="mt-6 rounded-2xl border border-white/[0.10] bg-white/[0.04] px-4 py-4">
            <p className="text-[11px] font-semibold uppercase tracking-[0.28em] text-gold-400/80">What we ask</p>
            <p className="mt-1.5 text-[15px] leading-relaxed text-primary">
              One scheduled show a week for four weeks, and one story or bio-link post to your own audience. That&rsquo;s
              the whole deal.
            </p>
          </div>
        </div>
      </section>

      {/* ─── PROOF — only things that are true today ─── */}
      <section aria-label="What exists today" className="px-5 pb-12">
        <div className="mx-auto max-w-[560px] space-y-3">
          <h2 className="font-display text-[28px] font-extrabold tracking-tight">What already exists</h2>
          {PROOF.map(([title, body]) => (
            <div key={title} className="rounded-2xl border border-white/[0.08] bg-white/[0.03] px-4 py-4">
              <p className="text-[15px] font-bold text-white">{title}</p>
              <p className="mt-1 text-[13px] leading-relaxed text-secondary">{body}</p>
            </div>
          ))}

          {/* The honesty block sits in body text, not fine print. */}
          <div className="rounded-2xl border border-gold-400/25 bg-gold-400/[0.06] px-4 py-4">
            <p className="text-[15px] leading-relaxed text-primary">
              We&rsquo;re new. <span className="font-semibold text-white">There is no audience here yet.</span> You bring your
              room; we bring the rails, the money and a founder who shows up. If you want a platform that already has
              traffic, this isn&rsquo;t it — and nobody will pretend otherwise on a call.
            </p>
          </div>
        </div>
      </section>

      {/* ─── APPLY ─── */}
      <section id="apply" aria-label="Apply" className="px-5 pb-28 safe-area-pb">
        <div className="mx-auto max-w-[560px]">
          <div className="relative overflow-hidden rounded-3xl border border-white/[0.10] bg-white/[0.03] px-5 py-6">
            <div className="pointer-events-none absolute inset-x-8 top-0 h-px bg-gradient-to-r from-transparent via-gold-400/60 to-transparent" aria-hidden />

            {state === 'sent' ? (
              <div>
                <h2 className="font-display text-[26px] font-extrabold tracking-tight">You&rsquo;re in the pile</h2>
                <p className="mt-2 text-[15px] leading-relaxed text-secondary">
                  We watch a stream before every call, so give us a day. If your handle is public, that&rsquo;s where
                  we&rsquo;ll start.
                </p>
                {CALL_URL && (
                  <a
                    href={CALL_URL}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="btn-couture mt-5 flex min-h-[48px] items-center justify-center !py-3 text-sm"
                  >
                    Book the 20 minutes now
                  </a>
                )}
              </div>
            ) : (
              <>
                <h2 className="font-display text-[26px] font-extrabold tracking-tight">Apply for a founding slot</h2>
                <p className="mt-1.5 text-[13px] text-tertiary">
                  Six fields. We watch one of your streams before the call.
                </p>

                <div className="mt-5 space-y-3">
                  {FIELDS.map((f) => (
                    <div key={f.key}>
                      <label htmlFor={`f-${f.key}`} className="text-[11px] font-semibold uppercase tracking-[0.2em] text-tertiary">
                        {f.label}
                      </label>
                      <input
                        id={`f-${f.key}`}
                        value={form[f.key] || ''}
                        onChange={(e) => set(f.key, e.target.value)}
                        placeholder={f.placeholder}
                        autoCapitalize={f.key === 'handle' || f.key === 'contact' ? 'none' : 'sentences'}
                        className="mt-1.5 w-full min-h-[48px] rounded-2xl border border-white/10 bg-white/[0.05] px-4 text-sm text-white placeholder:text-tertiary focus:border-gold-400/40 focus:outline-none"
                      />
                    </div>
                  ))}
                </div>

                {error && <p className="mt-3 text-[13px] font-medium text-live">{error}</p>}

                {state === 'fallback' && (
                  <div className="mt-4 rounded-2xl border border-gold-400/30 bg-gold-400/[0.07] px-4 py-3.5">
                    <p className="text-[13px] leading-relaxed text-primary">
                      The form couldn&rsquo;t reach us. Your answers are saved on this device — send them straight to
                      Shawn instead and nothing is lost.
                    </p>
                    <a href={mailtoHref} className="btn-couture mt-3 flex min-h-[44px] items-center justify-center !py-2.5 text-[13px]">
                      Send it by email
                    </a>
                  </div>
                )}

                <button
                  onClick={submit}
                  disabled={state === 'sending'}
                  className="btn-couture mt-5 flex min-h-[52px] w-full items-center justify-center !py-3 text-[15px] disabled:opacity-50"
                >
                  {state === 'sending' ? 'Sending…' : 'Send my application'}
                </button>

                {CALL_URL && (
                  <a
                    href={CALL_URL}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="mt-3 block min-h-[44px] text-center text-[13px] font-semibold text-gold-400"
                  >
                    Or skip the form — book 20 minutes with me &rarr;
                  </a>
                )}
              </>
            )}
          </div>

          <p className="mt-6 text-center text-[11px] text-tertiary">
            Already have an account?{' '}
            <Link href="/become-creator" className="font-semibold text-gold-400">
              Set your room up now
            </Link>
          </p>
        </div>
      </section>
    </div>
  );
}
