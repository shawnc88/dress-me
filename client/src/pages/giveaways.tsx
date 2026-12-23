import Head from 'next/head';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Layout } from '@/components/layout/Layout';
import { PrizeInspector } from '@/components/touch';
import { EmptyLine } from '@/components/ui/EmptyLine';
import { goSignIn } from '@/lib/signIn';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

interface Giveaway {
  id: string;
  title: string;
  description: string;
  prizeDetails: string;
  prizeValueUsd: number;
  amoeMethod: string;
  eligibility: string;
  status: string;
  startDate: string;
  endDate: string;
  creator: {
    user: { username: string; displayName: string };
  };
  _count: { entries: number };
}

export default function Giveaways() {
  const [giveaways, setGiveaways] = useState<Giveaway[]>([]);
  const [loading, setLoading] = useState(true);
  const [entering, setEntering] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    fetch(`${API_URL}/api/giveaways`)
      .then((r) => {
        if (!r.ok) throw new Error('Failed to load');
        return r.json();
      })
      .then((data) => setGiveaways(data.giveaways || []))
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  }, []);

  async function enterGiveaway(id: string) {
    const token = localStorage.getItem('token');
    if (!token) {
      goSignIn();
      return;
    }

    setEntering(id);
    setMessage(null);

    try {
      const res = await fetch(`${API_URL}/api/giveaways/${id}/enter`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ entryMethod: 'amoe' }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || "Your entry didn't go through. Try again.");

      setMessage({ ok: true, text: "You're entered." });
      // Refresh to update entry count
      const refreshRes = await fetch(`${API_URL}/api/giveaways`);
      if (refreshRes.ok) {
        const refreshData = await refreshRes.json();
        setGiveaways(refreshData.giveaways || []);
      }
    } catch (err: any) {
      setMessage({ ok: false, text: err.message });
    } finally {
      setEntering(null);
    }
  }

  return (
    <Layout>
      <Head>
        <title>Giveaways - Be With Me</title>
      </Head>

      <div className="mx-auto max-w-[630px] px-4">
        <h1 className="t-h1 pt-1 text-primary">Giveaways</h1>
        <p className="mt-1.5 text-body text-secondary">Prizes from people who go live here. Entering is always free.</p>

        {message && <p role={message.ok ? 'status' : 'alert'} className={`mt-4 text-body ${message.ok ? 'text-primary' : 'text-live'}`}>{message.text}</p>}

        {loading ? (
          <div className="mt-5 h-40 rounded-2xl bg-ink-900" role="status" aria-label="Loading giveaways" />
        ) : failed ? (
          <EmptyLine title="The giveaways didn't load." detail="Check your connection and try again." />
        ) : giveaways.length === 0 ? (
          <EmptyLine title="No giveaways right now" detail="Follow people you like. When one of them starts a giveaway, it shows up here." action={{ label: 'Find people', href: '/search' }} />
        ) : (
          giveaways.map((g) => <GiveawayItem key={g.id} giveaway={g} onEnter={() => enterGiveaway(g.id)} isEntering={entering === g.id} />)
        )}

        <div className="mt-6 border-t border-hairline pt-4">
          <p className="text-body text-secondary">
            No purchase necessary to enter or win. A purchase does not improve your chances of winning.
            You must meet the eligibility requirements. Void where prohibited by law.
          </p>
          <Link href="/giveaway-rules" className="flex min-h-[44px] items-center text-body font-semibold text-primary active:opacity-60">Read the full rules</Link>
        </div>
      </div>
    </Layout>
  );
}

function GiveawayItem({ giveaway: g, onEnter, isEntering }: { giveaway: Giveaway; onEnter: () => void; isEntering: boolean }) {
  const [look, setLook] = useState(false);
  const ends = new Date(g.endDate).toLocaleDateString(undefined, { month: 'long', day: 'numeric' });
  const facts: [string, string][] = [
    ['Prize', `${g.prizeDetails}, worth $${(g.prizeValueUsd / 100).toFixed(0)}`],
    ['Who can enter', g.eligibility],
    ['Ends', ends],
    ['Free way to enter', g.amoeMethod],
  ];
  return (
    <section className="border-t border-hairline py-5 first-of-type:mt-3">
      <h2 className="t-h2 break-words text-primary">{g.title}</h2>
      <p className="text-body text-secondary">From {g.creator.user.displayName}{g._count.entries > 0 && `, ${g._count.entries.toLocaleString()} ${g._count.entries === 1 ? 'entry' : 'entries'} so far`}</p>
      {g.description && <p className="mt-2 whitespace-pre-line break-words text-chat text-primary">{g.description}</p>}
      <dl className="mt-3 space-y-2">
        {facts.filter(([, v]) => v).map(([k, v]) => (
          <div key={k} className="flex gap-3 text-body">
            <dt className="w-[132px] flex-none text-secondary">{k}</dt>
            <dd className="min-w-0 flex-1 break-words text-primary">{v}</dd>
          </div>
        ))}
      </dl>
      <button type="button" onClick={() => setLook(true)} aria-haspopup="dialog" aria-label={`Look at the prize: ${g.title}`} className="mt-1 flex min-h-[44px] items-center text-body font-semibold text-primary active:opacity-60">Look at the prize</button>
      <button type="button" onClick={onEnter} disabled={isEntering} aria-busy={isEntering || undefined} className="q-btn q-btn-lg q-btn-quiet mt-2 w-full">
        {isEntering ? 'Entering' : 'Enter for free'}
      </button>
      {look && (
        <PrizeInspector
          open
          onClose={() => setLook(false)}
          item={{ kind: 'prize', title: g.title, details: g.prizeDetails, valueUsd: Math.round(g.prizeValueUsd / 100), endsAt: g.endDate }}
          facts={[{ label: 'From', value: g.creator.user.displayName }]}
        />
      )}
    </section>
  );
}
