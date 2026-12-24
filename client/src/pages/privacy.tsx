import Head from 'next/head';
import { useEffect, useState } from 'react';
import { Layout } from '@/components/layout/Layout';
import { apiFetch } from '@/utils/api';

export default function Privacy() {
  // Said only while creators really are asked for ID.
  const [idCheck, setIdCheck] = useState(false);
  useEffect(() => { apiFetch<{ on: boolean }>('/api/threads/payout-check').then((r) => setIdCheck(r.on === true)).catch(() => {}); }, []);

  return (
    <Layout>
      <Head>
        <title>Privacy Policy · Be With Me</title>
      </Head>

      <div className="max-w-3xl mx-auto px-4 py-10 pb-24 safe-area-pb">
        {/* ─── Slim celebration header — chrome only, body stays readable ─── */}
        <header className="relative overflow-hidden celebration-canvas rounded-4xl border border-white/10 px-6 py-7 sm:px-8 mb-6 animate-rise">
          <div className="pointer-events-none absolute inset-x-0 top-0 h-px gradient-celebration opacity-70" />
          <p className="text-[13px] font-semibold uppercase tracking-[0.22em] text-tertiary mb-2">
            Your data, your call
          </p>
          <h1 className="font-sans text-3xl md:text-4xl font-extrabold tracking-tight text-white">
            Privacy <span className="text-celebration">Policy</span>
          </h1>
          <p className="mt-2 text-sm text-tertiary">Effective Date: April 19, 2026 · Last Updated: December 24, 2026</p>
        </header>

        {/* ─── Long-form body — subtle glass, high-contrast, easy to read ─── */}
        <div className="glass-card px-5 py-8 sm:px-8 sm:py-10 space-y-10 text-[15px] leading-7 text-primary [&_strong]:font-semibold [&_strong]:text-primary [&_li::marker]:text-tertiary">
          <p>
            Be With Me (&quot;we&quot;, &quot;us&quot;, &quot;our&quot;) operates the Be With Me live-streaming
            platform available at bewithme.live and via the Be With Me iOS app. This
            Privacy Policy explains what personal information we collect, how we use
            it, who we share it with, and the choices and rights you have. By using
            Be With Me you agree to the practices described here.
          </p>

          <Section number="1" title="Information We Collect">
            <p className="mb-2"><strong>Account information.</strong> When you register we collect your
            email address, chosen username, display name, password (stored as a
            bcrypt hash — never in plain text), and your birth date.</p>
            <p className="mb-2"><strong>Your birth date.</strong> We ask for it when you sign up. If your
            account is from before we asked at sign-up, we ask once in the app. We use it only
            to work out whether you are 18 or over, because Be With Me is for adults. No ID is needed. Other people never see
            it, and the app does not show it back to you or to our team. The owner of Be With Me
            can see only whether an account is 18 or over, under 18, or has not answered. If
            the date is wrong, write to{' '}
            <a href="mailto:support@bewithme.live" className="text-primary underline underline-offset-2">support@bewithme.live</a>{' '}
            and we will correct it. If you tell us at sign-up that you are under 18, we do not
            make an account or keep your details. Your device remembers that answer for a
            day, without the date. If you tell us later, in an account you already have, the
            account closes: you cannot sign in and other people cannot see it, and we never tell
            them why. We keep what is in it, so that it can open again if the date was wrong or
            when you turn 18, unless you ask us to delete it or delete it yourself.</p>
            <p className="mb-2"><strong>Profile content.</strong> Optional profile photo, bio, links you
            add yourself, and preferences.</p>
            <p className="mb-2"><strong>User-generated content.</strong> Live streams (video + audio),
            stream replays, chat messages, direct messages, reels, stories, posts,
            gifts you send or receive, invites and comments.</p>
            <p className="mb-2"><strong>Device + technical data.</strong> Device type, operating system,
            app version, IP address (used for security and abuse prevention), crash
            diagnostics, approximate location derived from IP.</p>
            <p className="mb-2"><strong>Usage data.</strong> Streams watched, gifts sent, follows,
            subscriptions, session timestamps, engagement events used to personalize
            your feed.</p>
            <p className="mb-2"><strong>Payment + subscription data.</strong> When you buy coins or
            subscribe to a creator, we collect transaction identifiers, the amount
            purchased, and the product. Card numbers and full billing details are
            handled by our payment processors — we never see or store them.</p>
            {idCheck && (
              <p className="mb-2"><strong>ID check before a payout.</strong> Before we pay a creator,
              we check once who they are. Stripe does this for us: with your agreement it collects
              photos of your government ID, a selfie and the details on the ID, and uses the shape
              of your face to check that the two match. We keep only the result, a short
              code for what went wrong if it didn&apos;t work, when it happened, how many tries it took,
              Stripe&apos;s reference numbers and, if a person here checked you instead, who did that and when.
              We do not keep your ID, its
              details or the pictures. If your ID gives your age, we compare it with 18 and keep
              only whether you are old enough. If you would rather not use a face check, write to{' '}
              <a href="mailto:support@bewithme.live" className="text-primary underline underline-offset-2">support@bewithme.live</a>{' '}
              and a person will help you another way.</p>
            )}
            <p className="mb-2"><strong>Camera + microphone.</strong> Accessed only when you explicitly
            start a stream or join a Suite video call, or tap the microphone in your
            studio in a web browser. Streams are ephemeral unless you opt to save a
            replay.</p>
            <p className="mb-2"><strong>What you ask the studio helper.</strong> The helper in Your
            studio works on your own device. If you tap its microphone, your browser&apos;s
            own speech service (for example Apple&apos;s or Google&apos;s) turns your voice into
            text; we do not receive the recording. We do not store or log what you say or
            type to it. A show you confirm is saved like any other show, with its title.</p>
          </Section>

          <Section number="2" title="How We Use Information">
            <ul className="list-disc pl-5 space-y-1">
              <li>Operate the service — authenticate you, run livestreams, deliver messages, process purchases.</li>
              <li>Personalize your feed, recommendations, and notifications.</li>
              <li>Process subscriptions, virtual-currency transactions, and creator payouts.</li>
              <li>Keep the platform safe — detect fraud, abuse, spam, CSAM, and policy violations.</li>
              <li>Respond to customer support requests.</li>
              <li>Improve the product (aggregate analytics, bug diagnostics).</li>
              <li>Send transactional email (e.g. password resets). We do not send marketing email without your opt-in.</li>
              <li>Comply with legal obligations.</li>
            </ul>
          </Section>

          <Section number="3" title="Legal Bases (EEA/UK users)">
            <p className="mb-2">We process personal data on these legal bases under GDPR/UK GDPR:</p>
            <ul className="list-disc pl-5 space-y-1">
              <li><strong>Contract</strong> — to provide the Be With Me service you signed up for.</li>
              <li><strong>Legitimate interests</strong> — security, fraud prevention, product improvement, and limited analytics.</li>
              <li><strong>Consent</strong> — for camera/microphone access, optional tracking, and where required by law.</li>
              <li><strong>Legal obligation</strong> — to respond to lawful government requests.</li>
            </ul>
          </Section>

          <Section number="4" title="Third-Party Processors">
            <p className="mb-2">We use the following providers to run the service. Each has its
            own privacy policy governing the data they process on our behalf.</p>
            <ul className="list-disc pl-5 space-y-1">
              <li><strong>Mux</strong> — live video ingest, HLS playback, replay storage.</li>
              <li><strong>LiveKit</strong> — WebRTC for multi-guest Suite video calls.</li>
              <li><strong>Render</strong> — backend API hosting.</li>
              <li><strong>Vercel</strong> — web frontend hosting.</li>
              <li><strong>Stripe</strong> — web payments and subscription billing{idCheck && ', and the ID check before a creator is paid. Stripe keeps what it collects under its own privacy policy'}.</li>
              <li><strong>Apple</strong> — in-app purchases (iOS) via StoreKit.</li>
              <li><strong>Resend</strong> — transactional email delivery.</li>
              <li><strong>Sentry</strong> — application error monitoring and crash reporting.</li>
              <li><strong>Anthropic / OpenAI</strong> — AI-assisted content moderation and, where enabled, creator analytics. Where the studio helper&apos;s extra reading is switched on, and only when the helper is not sure what you meant, the words you typed or said and your local date and time are sent to Anthropic to be understood. Your name, email, account and earnings are not sent with them.</li>
            </ul>
            <p className="mt-3">We do not sell your personal data to any third party.</p>
          </Section>

          <Section number="5" title="Data Sharing">
            <p className="mb-2">Your account display name, username, avatar, public posts, public
            streams, and chat messages in public streams are visible to other Be
            With Me users. Direct messages are visible only to the participants.</p>
            <p className="mb-2">We share personal information outside the service only:</p>
            <ul className="list-disc pl-5 space-y-1">
              <li>With the processors listed in Section 4, strictly as needed to operate the service.</li>
              <li>To comply with valid legal process (subpoena, court order, law enforcement request) — we notify affected users unless prohibited.</li>
              <li>To protect the safety of our users or the public.</li>
              <li>In connection with a corporate transaction (merger, acquisition) — we will update this policy and notify you.</li>
            </ul>
          </Section>

          <Section number="6" title="Data Retention">
            <p className="mb-2">We retain personal data only as long as we need it.</p>
            <ul className="list-disc pl-5 space-y-1">
              <li><strong>Account data</strong> — while your account is active. When you delete your account, personal fields (email, username, bio, avatar) are anonymized within 24 hours and your birth date is deleted.</li>
              <li><strong>Live streams</strong> — replays retained for 90 days unless you save or archive.</li>
              <li><strong>Chat messages</strong> — retained with the stream for up to 12 months, then pruned in batches.</li>
              <li><strong>Direct messages</strong> — retained until both participants delete them.</li>
              <li><strong>Payment records</strong> — retained for 7 years for tax and accounting compliance (with PII minimized).</li>
              <li><strong>Security logs</strong> — retained up to 12 months.</li>
            </ul>
          </Section>

          <Section number="7" title="Your Rights">
            <p className="mb-2">You have the right to:</p>
            <ul className="list-disc pl-5 space-y-1">
              <li><strong>Access</strong> — request a copy of the personal data we hold about you.</li>
              <li><strong>Correction</strong> — update inaccurate information (you can edit most of this directly in your profile settings).</li>
              <li><strong>Deletion</strong> — delete your account in-app via Profile → Settings → Delete Account, or by emailing us. See Section 8 for details.</li>
              <li><strong>Portability</strong> — request your data in a machine-readable format.</li>
              <li><strong>Object / restrict</strong> — object to processing based on legitimate interest.</li>
              <li><strong>Withdraw consent</strong> — at any time where processing is consent-based.</li>
              <li><strong>Non-discrimination (CCPA)</strong> — we will not penalize you for exercising your rights.</li>
              <li><strong>Complaint</strong> — lodge a complaint with your local data protection authority.</li>
            </ul>
            <p className="mt-2">To exercise any of these rights, email{' '}
              <a href="mailto:stopresolutions1@gmail.com" className="text-accent-violet underline decoration-accent-violet/40 underline-offset-2 transition hover:text-white hover:decoration-white/60 hover:drop-shadow-[0_0_8px_rgba(124,92,255,0.55)]">stopresolutions1@gmail.com</a>.
              We respond within 30 days.
            </p>
          </Section>

          <Section number="8" title="Account Deletion">
            <p className="mb-2">You can delete your account at any time from within the app:
            <strong> Profile → Settings → Delete Account</strong>. When you delete your account:</p>
            <ul className="list-disc pl-5 space-y-1">
              <li>Your email, username, display name, bio, and avatar are anonymized within 24 hours.</li>
              <li>Any active Stripe subscriptions are canceled immediately.</li>
              <li>Your streams are ended, your creator profile is hidden, and follower relationships are removed.</li>
              <li>Content you posted (chat messages, gifts sent) remains visible where required to preserve conversation context for other users, but is attributed to &quot;Deleted user&quot;.</li>
              {idCheck && <li>If you did an ID check, we ask Stripe to erase what it collected. If a payout was asked for, we keep only the result with its record.</li>}
              <li>Payment records may be retained for tax and accounting compliance.</li>
            </ul>
          </Section>

          <Section number="9" title="Security">
            <p>We use industry-standard security measures including TLS/HTTPS for
            all network traffic, encrypted password storage (bcrypt), signed
            webhook verification, rate limiting, and regular security audits. No
            system is perfectly secure; in the event of a breach affecting your
            personal data, we will notify you in accordance with applicable law.</p>
          </Section>

          <Section number="10" title="Age Restriction">
            <p className="mb-2">Be With Me is intended for users <strong>18 and older</strong>. We do
            not knowingly collect personal data from anyone under 18, and an account whose
            birth date is under 18 is closed (see section 1). If you
            believe a child has provided us information, email us at{' '}
            <a href="mailto:stopresolutions1@gmail.com" className="text-accent-violet underline decoration-accent-violet/40 underline-offset-2 transition hover:text-white hover:decoration-white/60 hover:drop-shadow-[0_0_8px_rgba(124,92,255,0.55)]">stopresolutions1@gmail.com</a>{' '}
            and we will delete it promptly.</p>
          </Section>

          <Section number="11" title="International Transfers">
            <p>We are based in the United States and our primary infrastructure is
            hosted in the United States. If you use Be With Me from outside the
            US, your data will be transferred to and processed in the US under
            appropriate safeguards (e.g. Standard Contractual Clauses where
            required).</p>
          </Section>

          <Section number="12" title="Cookies + Local Storage">
            <p className="mb-2">We use first-party cookies and browser localStorage to keep you
            signed in, remember preferences, and operate the service. We do not
            use advertising cookies. On iOS, if we integrate analytics that use
            device identifiers, we first ask for your permission via Apple&apos;s App
            Tracking Transparency prompt.</p>
          </Section>

          <Section number="13" title="California Privacy (CCPA)">
            <p className="mb-2">California residents have additional rights: to know what personal
            information we collect, use, and share; to delete personal
            information; to opt out of any sale or sharing (we do not sell or
            share for cross-context behavioral advertising); and to limit use of
            sensitive personal information. We do not discriminate against users
            who exercise these rights.</p>
          </Section>

          <Section number="14" title="Changes">
            <p>We may update this policy as the service evolves. Material changes
            will be notified in-app and/or by email. Continued use of Be With Me
            after an update means you accept the revised policy.</p>
          </Section>

          <Section number="15" title="Contact">
            <p className="mb-2">Questions, concerns, or requests about this policy?</p>
            <p>
              Be With Me · 1 Stop Resolutions LLC<br />
              Email:{' '}
              <a href="mailto:stopresolutions1@gmail.com" className="text-accent-violet underline decoration-accent-violet/40 underline-offset-2 transition hover:text-white hover:decoration-white/60 hover:drop-shadow-[0_0_8px_rgba(124,92,255,0.55)]">
                stopresolutions1@gmail.com
              </a>
            </p>
          </Section>
        </div>
      </div>
    </Layout>
  );
}

// Rotating accent hues for section headings — color in the chrome, calm in the body.
const SECTION_ACCENTS = [
  'text-accent-violet',
  'text-accent-cyan',
  'text-accent-blue',
  'text-accent-pink',
] as const;

function Section({ number, title, children }: { number: string; title: string; children: React.ReactNode }) {
  const accent = SECTION_ACCENTS[(parseInt(number, 10) - 1) % SECTION_ACCENTS.length] ?? SECTION_ACCENTS[0];
  return (
    <section className="scroll-mt-24">
      <h2 className={`font-sans text-base sm:text-lg font-bold tracking-tight mb-3 ${accent}`}>
        <span className="opacity-60">{number}.</span> {title}
      </h2>
      {children}
    </section>
  );
}
