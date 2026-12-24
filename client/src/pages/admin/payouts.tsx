import { useState, useEffect, useCallback } from 'react';
import { goBack } from '@/lib/back';
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { motion } from 'framer-motion';
import { ChevronLeft, DollarSign, Clock, CheckCircle2, XCircle, Copy } from 'lucide-react';
import { apiFetch } from '@/utils/api';
import { getStoredUser } from '@/utils/authUser';

/** Sent only while creators are asked for ID before they are paid. */
interface IdCheck { status: 'checked' | 'by_hand' | 'under_18' | 'age_refused' | 'not_checked'; at: string | null; by: string | null; ageRead: boolean }

const idCheckWords = ({ status, at, by, ageRead }: IdCheck) => {
  const when = at ? ` on ${new Date(at).toLocaleDateString()}` : '';
  if (status === 'checked') return `ID checked${when}${ageRead ? '' : '. Age checked by Stripe only'}`;
  if (status === 'by_hand') return `Checked by hand${by ? ` by @${by}` : ''}${when}`;
  if (status === 'under_18') return `The ID says under 18${when}`;
  if (status === 'age_refused') return `Stripe turned them away${when} because of their age`;
  return 'ID not checked';
};
const mayBePaid = ({ status }: IdCheck) => status === 'checked' || status === 'by_hand';
/** The refusal in a sentence about them, or nothing when there was none. */
const ageRefusal = ({ status }: IdCheck, who: string) => (status === 'under_18' ? `Stripe's ID check says ${who} is under 18.` : status === 'age_refused' ? `Stripe turned ${who} away because of their age.` : '');
const idCheckColor = (check: IdCheck) => (mayBePaid(check) ? 'text-accent-green' : check.status === 'not_checked' ? 'text-accent-amber' : 'text-red-400');

interface PayoutRow {
  id: string;
  amountCents: number;
  threads: number;
  method: string;
  handle: string;
  status: 'PENDING' | 'PAID' | 'REJECTED';
  reference: string | null;
  note: string | null;
  createdAt: string;
  paidAt: string | null;
  creator: { username: string; displayName: string; email: string; closed?: boolean } | null;
  idCheck?: IdCheck;
  needsReview?: boolean;
  reviewAmountCents?: number;
  // Pending requests only.
  reviewFlags?: Array<{ paymentKey: string; reason: string; amountCents: number; threads: number; heldThreads?: number; createdAt: string }>;
  giftSources?: {
    giftedThreads: number;
    unpaidThreads: number;
    senders: number;
    unpaidSenders: number;
  } | null;
}

export default function AdminPayouts() {
  const router = useRouter();
  const [currentUser] = useState(() => getStoredUser());
  const [rows, setRows] = useState<PayoutRow[]>([]);
  const [pendingTotal, setPendingTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [actionId, setActionId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refInputs, setRefInputs] = useState<Record<string, string>>({});

  const [idCheckOn, setIdCheckOn] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiFetch<{ requests: PayoutRow[]; pendingTotalCents: number; idCheckOn?: boolean }>('/api/admin/payouts');
      setRows(data.requests);
      setPendingTotal(data.pendingTotalCents);
      setIdCheckOn(!!data.idCheckOn);
    } catch {
      router.replace('/');
    }
    setLoading(false);
  }, [router]);

  useEffect(() => {
    if (currentUser && currentUser.role !== 'ADMIN') { router.replace('/'); return; }
    load();
  }, [currentUser, load, router]);

  async function markPaid(row: PayoutRow) {
    const { id } = row;
    const unchecked = row.idCheck && !mayBePaid(row.idCheck) ? row.idCheck : undefined;
    const refusal = unchecked && ageRefusal(unchecked, 'this creator');
    if (unchecked && !confirm(refusal
      ? `${refusal} Mark $${(row.amountCents / 100).toFixed(2)} as paid anyway?`
      : `Nobody has checked this creator's ID. Mark $${(row.amountCents / 100).toFixed(2)} as paid without a check?`,
    )) return;
    const flagged = row.needsReview ? row.reviewAmountCents ?? 0 : null;
    if (flagged !== null && !confirm(
      `$${(flagged / 100).toFixed(2)} of this creator's earnings came from refunded, disputed or test payments. Mark the full $${(row.amountCents / 100).toFixed(2)} as paid anyway?`,
    )) return;
    setActionId(id);
    setError(null);
    try {
      await apiFetch(`/api/admin/payouts/${id}/paid`, {
        method: 'POST',
        body: JSON.stringify({ reference: refInputs[id] || undefined, acknowledgedReviewCents: flagged ?? undefined, acknowledgedNoIdCheck: unchecked?.status }),
      });
    } catch (err: any) {
      setError(err?.message || 'That did not save. Check the request and try again.');
    }
    await load();
    setActionId(null);
  }

  async function reject(id: string) {
    if (!confirm('Reject this payout and return the threads to the creator?')) return;
    setActionId(id);
    setError(null);
    try {
      await apiFetch(`/api/admin/payouts/${id}/reject`, { method: 'POST', body: JSON.stringify({}) });
    } catch (err: any) {
      setError(err?.message || 'That did not save. Check the request and try again.');
    }
    await load();
    setActionId(null);
  }

  const pending = rows.filter(r => r.status === 'PENDING');
  const settled = rows.filter(r => r.status !== 'PENDING');

  return (
    <div className="min-h-screen bg-ink-950 text-white">
      <Head><title>Payouts - Admin</title></Head>
      {/* safe-area-pb cancels pb-24, which would leave the hand-check button under the tab bar. */}
      <div className={`max-w-[720px] mx-auto px-4 py-6 space-y-6 ${idCheckOn ? 'pb-[calc(6rem+env(safe-area-inset-bottom,0px))]' : 'pb-24 safe-area-pb'}`}>
        <div className="flex items-center gap-3">
          <Link href="/admin" onClick={(e) => { e.preventDefault(); goBack('/admin'); }} className="w-10 h-10 rounded-full bg-white/[0.05] border border-white/10 flex items-center justify-center text-primary hover:text-white transition-colors">
            <ChevronLeft className="w-5 h-5" />
          </Link>
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.28em] text-accent-green/80">Money out the door</p>
            <h1 className="text-2xl font-extrabold tracking-tight">Payouts</h1>
          </div>
        </div>

        <div className="relative overflow-hidden bg-white/[0.03] rounded-3xl border border-accent-green/25 p-4">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-accent-green/10 border border-accent-green/25 flex items-center justify-center">
              <DollarSign className="w-5 h-5 text-accent-green" />
            </div>
            <div>
              <p className="text-tertiary text-[11px] uppercase tracking-[0.16em]">Pending — pay this batch</p>
              <p className="text-accent-green font-extrabold tracking-tight text-2xl">${(pendingTotal / 100).toFixed(2)}</p>
            </div>
          </div>
        </div>

        {error && <p role="alert" className="text-red-400 text-sm">{error}</p>}

        {loading && <p className="text-tertiary text-sm text-center py-10">Loading…</p>}

        {!loading && pending.length === 0 && (
          <div className="bg-white/[0.03] rounded-3xl border border-white/[0.08] py-10 text-center">
            <p className="text-tertiary text-sm">No pending payouts. All caught up. 🎉</p>
          </div>
        )}

        {pending.map(r => (
          <div key={r.id} className="bg-white/[0.04] rounded-3xl border border-accent-amber/25 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="min-w-0">
                <p className="text-white font-bold text-base">
                  ${(r.amountCents / 100).toFixed(2)} → {r.creator?.displayName || 'Unknown'}{' '}
                  <span className="text-tertiary font-medium text-sm">@{r.creator?.username}</span>
                  {r.creator?.closed && <span className="ml-2 text-sm font-medium text-live">Account closed</span>}
                </p>
                <p className="text-tertiary text-[13px] mt-0.5">
                  {r.method} · <span className="text-primary select-all">{r.handle}</span>
                </p>
                <p className="text-tertiary text-[11px] mt-0.5">
                  {r.threads.toLocaleString()} threads · requested {new Date(r.createdAt).toLocaleDateString()} · {r.creator?.email}
                </p>
              </div>
              <button
                onClick={() => navigator.clipboard?.writeText(r.handle).catch(() => {})}
                aria-label="Copy handle"
                className="w-10 h-10 rounded-full bg-white/[0.05] border border-white/10 flex items-center justify-center text-tertiary hover:text-white flex-shrink-0"
              >
                <Copy className="w-4 h-4" />
              </button>
            </div>
            {r.idCheck && <p className={`text-sm font-bold ${idCheckColor(r.idCheck)}`}>{idCheckWords(r.idCheck)}</p>}
            {!!r.reviewFlags?.length && (
              <div className="rounded-2xl bg-red-400/[0.08] border border-red-400/30 px-3.5 py-3 space-y-1">
                <p className="text-red-400 text-sm font-bold">
                  Review first: ${((r.reviewAmountCents ?? 0) / 100).toFixed(2)} came from refunded, disputed or test payments
                </p>
                {r.reviewFlags.map(f => (
                  <p key={f.paymentKey} className="text-secondary text-[12px]">
                    ${(f.amountCents / 100).toFixed(2)} · {f.reason} · {new Date(f.createdAt).toLocaleDateString()}
                    {!!f.heldThreads && ` · ${f.heldThreads.toLocaleString()} of ${f.threads.toLocaleString()} threads were still on hold, so they are not in this request`}
                  </p>
                ))}
              </div>
            )}
            {r.giftSources && r.giftSources.giftedThreads > 0 && (
              <div className="rounded-2xl bg-white/[0.03] border border-white/[0.08] px-3.5 py-3">
                <p className="text-white text-[13px] font-semibold">
                  {Math.round((r.giftSources.unpaidThreads / r.giftSources.giftedThreads) * 100)}% of all their gifts came from accounts with no standing coin purchase
                </p>
                <p className="text-tertiary text-[12px] mt-0.5">
                  {r.giftSources.unpaidThreads.toLocaleString()} of {r.giftSources.giftedThreads.toLocaleString()} threads · {r.giftSources.unpaidSenders} of {r.giftSources.senders} senders. Free coins count here too, so check who sent them before paying.
                </p>
              </div>
            )}
            <input
              value={refInputs[r.id] || ''}
              onChange={e => setRefInputs(p => ({ ...p, [r.id]: e.target.value }))}
              placeholder="Transfer reference (e.g. Wise #12345)"
              className="w-full min-h-[44px] rounded-2xl bg-white/[0.05] border border-white/10 px-4 text-white text-sm placeholder:text-tertiary focus:outline-none focus:border-accent-green/40"
            />
            <div className="flex gap-2">
              <motion.button
                whileTap={{ scale: 0.97 }}
                onClick={() => markPaid(r)}
                disabled={actionId === r.id}
                className="flex-1 min-h-[44px] rounded-full bg-accent-green text-ink-950 text-sm font-bold flex items-center justify-center gap-2 no-select disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4" /> {actionId === r.id ? 'Saving…' : 'Mark paid'}
              </motion.button>
              <motion.button
                whileTap={{ scale: 0.97 }}
                onClick={() => reject(r.id)}
                disabled={actionId === r.id}
                className="min-h-[44px] px-5 rounded-full bg-white/[0.05] border border-red-400/30 text-red-400 text-sm font-bold no-select disabled:opacity-50"
              >
                Reject
              </motion.button>
            </div>
          </div>
        ))}

        {idCheckOn && <CheckByHand onDone={load} />}

        {settled.length > 0 && (
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.28em] text-tertiary mb-2">History</p>
            <div className="space-y-1.5">
              {settled.map(r => (
                <div key={r.id} className="flex items-center justify-between rounded-2xl bg-white/[0.03] border border-white/[0.06] px-3.5 py-2.5">
                  <div className="flex items-center gap-2 min-w-0">
                    {r.status === 'PAID'
                      ? <CheckCircle2 className="w-4 h-4 text-accent-green flex-shrink-0" />
                      : <XCircle className="w-4 h-4 text-red-400 flex-shrink-0" />}
                    <div className="min-w-0">
                      <p className="text-white text-[13px] font-semibold truncate">
                        ${(r.amountCents / 100).toFixed(2)} · @{r.creator?.username} · {r.method}
                      </p>
                      <p className="text-tertiary text-[11px] truncate">
                        {r.status === 'PAID'
                          ? `Paid ${r.paidAt ? new Date(r.paidAt).toLocaleDateString() : ''}${r.reference ? ` · ref ${r.reference}` : ''}`
                          : r.note || 'Rejected — threads returned'}
                      </p>
                    </div>
                  </div>
                  <Clock className="w-3.5 h-3.5 text-decorative flex-shrink-0" />
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

interface Found { creatorId: string; username: string; displayName: string; closed?: boolean; idCheck: IdCheck }

/** For a creator who can't or won't use the face check and wrote to support. */
function CheckByHand({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState('');
  const [found, setFound] = useState<Found | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const find = (username: string) => apiFetch<Found>(`/api/admin/id-checks/${encodeURIComponent(username)}`);

  async function look() {
    setBusy(true);
    setError('');
    setFound(null);
    try {
      setFound(await find(name.trim()));
    } catch (err: any) {
      setError(err?.message || 'That did not work. Try again.');
    }
    setBusy(false);
  }
  async function mark(who: Found) {
    const refusal = ageRefusal(who.idCheck, `@${who.username}`);
    if (!confirm(refusal
      ? `${refusal} Only go on if you have seen proof that they are 18 or over. Mark them as checked?`
      : `Mark @${who.username} as checked by hand? They can then ask for payouts. Your name and the date are kept, and you can't undo it here.`)) return;
    setBusy(true);
    setError('');
    try {
      setFound(await apiFetch<Found>(`/api/admin/id-checks/${who.creatorId}`, { method: 'POST', body: JSON.stringify({ acknowledgedAgeRefused: !!refusal }) }));
      onDone();
    } catch (err: any) {
      setError(err?.message || 'That did not work. Try again.');
      // Stripe may have answered since they were looked up: show what is true now.
      await find(who.username).then(setFound).catch(() => {});
    }
    setBusy(false);
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); if (name.trim() && !busy) look(); }} className="bg-white/[0.03] rounded-3xl border border-white/[0.08] p-4 space-y-3">
      <div>
        <label htmlFor="id-check-name" className="text-white font-bold text-base">Check someone&apos;s ID by hand</label>
        <p className="text-tertiary text-[13px] mt-0.5">For a creator who can&apos;t use the face check and wrote to support. Look at their ID first, and don&apos;t save a copy here.</p>
      </div>
      <div className="flex gap-2">
        <input
          id="id-check-name"
          value={name}
          onChange={(e) => { setName(e.target.value); setFound(null); setError(''); }}
          placeholder="Username"
          autoCapitalize="none"
          autoComplete="off"
          className="flex-1 min-w-0 min-h-[44px] rounded-2xl bg-white/[0.05] border border-white/10 px-4 text-white text-sm placeholder:text-tertiary focus:outline-none focus:border-accent-green/40"
        />
        <button type="submit" disabled={busy} className="min-h-[44px] px-5 rounded-full bg-white/[0.05] border border-white/10 text-white text-sm font-bold disabled:opacity-50">Find</button>
      </div>
      {error && <p role="alert" className="text-red-400 text-sm">{error}</p>}
      {found && (
        <div className="space-y-3">
          <div>
            <p className="text-white text-sm font-semibold break-words">{found.displayName} <span className="text-tertiary font-medium">@{found.username}</span></p>
            {found.closed && <p className="text-sm text-live">Account closed. Correct the birthday under Users before you check their ID.</p>}
            <p className={`text-sm font-bold ${idCheckColor(found.idCheck)}`}>{idCheckWords(found.idCheck)}</p>
          </div>
          {!found.closed && !mayBePaid(found.idCheck) && (
            <button type="button" onClick={() => mark(found)} disabled={busy} className="w-full min-h-[44px] rounded-full bg-accent-green text-ink-950 text-sm font-bold disabled:opacity-50">
              {busy ? 'Saving…' : 'Mark as checked by hand'}
            </button>
          )}
        </div>
      )}
    </form>
  );
}
