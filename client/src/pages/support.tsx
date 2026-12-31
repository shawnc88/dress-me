import Head from 'next/head';
import { SeoGuideLinks } from '@/components/seo/SeoGuideLinks';
import Link from 'next/link';
import { ReactNode } from 'react';
import { Layout } from '@/components/layout/Layout';
import { Row } from '@/components/ui/Row';
import { CURRENCY } from '@/lib/currency';

const link = 'text-primary underline underline-offset-2';
const Mail = () => <a href="mailto:support@bewithme.live" className={link}>support@bewithme.live</a>;

export default function Support() {
  return (
    <Layout>
      <Head>
        <title>Help - Be With Me</title>
        <meta name="description" content="Get help with your Be With Me account, subscriptions, payments and content." />
      </Head>

      <div className="mx-auto max-w-[630px] px-4">
        <h1 className="t-h1 pt-1 text-primary">Help</h1>
        <p className="mt-1.5 text-body text-secondary">Write to us and a person answers, usually within a day, Monday to Friday.</p>
        <a href="mailto:support@bewithme.live" className="q-btn q-btn-lg q-btn-gold mt-5 w-full">Email support</a>
        <p className="mt-2.5 text-center text-body text-secondary">support@bewithme.live</p>

        <h2 className="t-h2 pb-1 pt-8 text-primary">Common questions</h2>
        <div>
          <Faq q="How do I cancel a subscription?">
            On iPhone, open Settings, tap your name, then Subscriptions, then Be With Me Live, and cancel there.
            On the web, open your settings here and choose Plus, or open the profile of the person you&apos;re a member of.
            You keep what you paid for until the end of the period.
          </Faq>
          <Faq q="How do I delete my account?">
            Open your profile and scroll to the bottom. Delete account is the last thing on the page.
            It removes your content from view and can&apos;t be undone.
          </Faq>
          <Faq q={`I paid but my ${CURRENCY.many} or membership didn't arrive.`}>
            A payment can take a few minutes to confirm. If it has been longer than 15 minutes, email <Mail /> with
            your transaction ID and we&apos;ll sort it out.
          </Faq>
          <Faq q="Why is my account closed?">
            Be With Me is for people 18 and over, so an account closes when its birth date is under 18. If the date was wrong,
            write to <Mail /> from the email on your account and we&apos;ll check it. To delete a closed account, log in and choose
            Delete account.
          </Faq>
          <Faq q="How do I report someone?">
            Tap the three dots on a clip, a show or a profile and choose Report or block. If someone is in danger, contact
            your local emergency services first, then email us.
          </Faq>
          <Faq q="How do I go live and get paid?">
            Open your profile and tap Become a creator. Then you can go live, get gifts and offer memberships.
            You ask for a payout on your Earnings page, and it is sent by Wise or Payoneer.
          </Faq>
          <Faq q="I forgot my password.">
            <Link href="/auth/forgot-password" className={link}>Ask for a reset link</Link> with the email on your account.
          </Faq>
          <Faq q={`What happens to my ${CURRENCY.many} if I cancel?`}>
            The {CURRENCY.many} you bought stay in your balance and don&apos;t expire.
          </Faq>
        </div>

        <div className="mt-6 border-t border-hairline">
          <Row title="Terms" href="/terms" />
          <Row title="Privacy" href="/privacy" />
          <Row title="Safety" href="/safety" />
        </div>
        <SeoGuideLinks />
      </div>
    </Layout>
  );
}

function Faq({ q, children }: { q: string; children: ReactNode }) {
  return (
    <section className="border-t border-hairline py-4 first:border-t-0">
      <h3 className="t-name text-primary">{q}</h3>
      <p className="mt-1 text-body text-secondary">{children}</p>
    </section>
  );
}
