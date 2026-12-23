import Head from 'next/head';
import { useRouter } from 'next/router';
import { useCallback, useEffect, useId, useState } from 'react';
import { Layout } from '@/components/layout/Layout';
import { EmptyLine } from '@/components/ui/EmptyLine';
import { Face } from '@/components/ui/Face';
import { GlassBottomSheet } from '@/components/ui/GlassBottomSheet';
import { StatRow, type Stat } from '@/components/ui/LiveStreamMetrics';
import { Row } from '@/components/ui/Row';
import { apiFetch } from '@/utils/api';

const TIER: Record<string, string> = { SUPPORTER: 'Supporter', VIP: 'VIP', INNER_CIRCLE: 'Inner Circle' };
const nameOf = (n?: string) => (n ? TIER[n] ?? n.replace(/_/g, ' ') : 'Member');
const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

export default function SubscriptionDashboard() {
  const router = useRouter();
  const id = useId();
  const [tiers, setTiers] = useState<any[] | null>(null);
  const [mrr, setMrr] = useState(0);
  const [error, setError] = useState<'' | 'creator' | 'failed'>('');
  const [members, setMembers] = useState<any[] | 'failed'>();
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState('');
  const [editing, setEditing] = useState<any>(null);
  const [price, setPrice] = useState('');
  const [saving, setSaving] = useState(false);
  const [priceError, setPriceError] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const data = await apiFetch('/api/creator-tiers/me/all');
      setTiers(data.tiers || []);
      setMrr(data.mrr || 0);
      const creatorId = data.tiers?.[0]?.creatorId;
      if (creatorId) {
        apiFetch(`/api/fan-subscriptions/creator/${creatorId}/subscribers`).then((d) => setMembers(d.subscribers || [])).catch(() => setMembers('failed'));
      }
    } catch (err: any) {
      setError(err?.statusCode === 403 || err?.statusCode === 404 ? 'creator' : 'failed');
    }
  }, []);
  useEffect(() => {
    if (!localStorage.getItem('token')) { router.push('/auth/login'); return; }
    load();
  }, [router, load]);

  async function start() {
    if (starting) return;
    setStarting(true); setStartError('');
    try {
      await apiFetch('/api/creator-tiers', { method: 'POST' });
      await load();
    } catch {
      setStartError("That didn't work. Try again.");
    } finally { setStarting(false); }
  }

  async function savePrice() {
    if (saving) return;
    const cents = Math.round(parseFloat(price) * 100);
    if (!(cents >= 99 && cents <= 99999)) { setPriceError('Pick a price from $0.99 to $999.99.'); return; }
    setSaving(true); setPriceError('');
    try {
      await apiFetch(`/api/creator-tiers/${editing.id}`, { method: 'PUT', body: JSON.stringify({ priceCents: cents }) });
      setEditing(null);
      await load();
    } catch (err: any) {
      setPriceError(err?.statusCode && err.statusCode < 500 ? err.message : "That didn't save. Try again.");
    } finally { setSaving(false); }
  }

  const active = (tiers ?? []).reduce((n, t) => n + (t.activeSubscribers || 0), 0);
  const left = (tiers ?? []).reduce((n, t) => n + (t.canceledSubscribers || 0), 0);
  const stats: Stat[] = active + left === 0 ? [] : [
    { label: active === 1 ? 'member' : 'members', value: active },
    ...(mrr > 0 ? [{ label: 'they pay a month', value: dollars(mrr) }] : []),
    ...(left > 0 ? [{ label: 'have left', value: left }] : []),
  ];

  return (
    <Layout title="Members">
      <Head><title>Members - Be With Me</title></Head>
      <div className="mx-auto max-w-[630px] px-4">
        {error === 'creator' ? (
          <EmptyLine title="Set up your creator page first" detail="Then you can offer memberships." action={{ label: 'Set up my page', href: '/become-creator', gold: true }} />
        ) : error ? (
          <EmptyLine title="Can't load your members" detail="Check your connection and try again." action={{ label: 'Try again', onClick: load }} />
        ) : !tiers ? (
          <p role="status" className="py-7 text-body text-secondary">Loading</p>
        ) : tiers.length === 0 ? (
          <>
            <EmptyLine title="You don't offer memberships yet" detail="People pay you every month. You start with three levels, and you set the prices."
              action={{ label: starting ? 'Setting them up' : 'Offer memberships', onClick: start, gold: true }} />
            {startError && <p role="alert" className="text-body text-live">{startError}</p>}
          </>
        ) : (
          <>
            <StatRow stats={stats} className="pb-7 pt-5" />
            <h2 className={`t-h2 pb-1 ${stats.length ? '' : 'pt-4'}`}>Memberships</h2>
            {tiers.map((t) => {
              const n = t.activeSubscribers || 0;
              return (
                <Row key={t.id} title={nameOf(t.name)}
                  detail={t.slotLimit ? `${n} of ${t.slotLimit} places taken` : n > 0 ? (n === 1 ? '1 member' : `${n} members`) : undefined}
                  value={`${dollars(t.priceCents)} a month`}
                  onClick={() => { setPrice((t.priceCents / 100).toFixed(2)); setPriceError(''); setEditing(t); }} />
              );
            })}
            <h2 className="t-h2 pb-1 pt-7">Your members</h2>
            {members === 'failed' ? <p className="py-3 text-body text-secondary">Can&apos;t load the list right now.</p>
              : members === undefined ? <p role="status" className="py-3 text-body text-secondary">Loading</p>
                : members.length === 0 ? <p className="py-3 text-body text-secondary">Nobody yet. People can join from your page or while you are live.</p>
                  : members.map((m) => (
                    <Row key={m.id} leading={<Face hueKey={m.user?.username} name={m.user?.displayName || '?'} src={m.user?.avatarUrl} />} title={m.user?.displayName}
                      detail={nameOf(m.tier?.name)} href={m.user?.username ? `/profile/${m.user.username}` : undefined} />
                  ))}
          </>
        )}
      </div>
      <GlassBottomSheet open={!!editing} onClose={() => setEditing(null)} title={editing ? `${nameOf(editing.name)} price` : undefined} maxHeight="80vh" locked={saving}>
        <label htmlFor={`${id}-p`} className="t-name block pb-2">Dollars a month</label>
        <input id={`${id}-p`} type="text" inputMode="decimal" value={price} onChange={(e) => { setPrice(e.target.value.replace(/[^\d.]/g, '')); setPriceError(''); }}
          aria-invalid={priceError ? true : undefined} aria-describedby={priceError ? `${id}-e` : undefined} className="input-field !bg-ink-800 tabular-nums" />
        {priceError && <p id={`${id}-e`} role="alert" className="pt-2 text-body text-live">{priceError}</p>}
        <button type="button" onClick={savePrice} aria-busy={saving || undefined} className="q-btn q-btn-gold q-btn-lg mt-5 w-full">{saving ? 'Saving' : 'Save price'}</button>
      </GlassBottomSheet>
    </Layout>
  );
}
