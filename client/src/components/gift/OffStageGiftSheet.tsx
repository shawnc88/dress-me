/**
 * OffStageGiftSheet — send a gift when the creator is NOT in a live room.
 *
 * One sheet, three doors: a public profile, a reel, a DM thread. Creators are
 * off stage ~95% of the week, so this is where most of the intent to pay
 * actually shows up; the old profile Gift button raised a three-second notice
 * and died.
 *
 * Contract (BUILD-CONTRACT.md → Gifts): POST /api/threads/gift with
 * { giftType, creatorId, surface, postId?, conversationId?, message? }.
 *   402 INSUFFICIENT_THREADS → top up in place, then resume the same send.
 *   403 PLUS_REQUIRED        → the Plus paywall, sourced 'halo'.
 *   400 SELF_GIFT            → you can't gift yourself.
 *   400 CREATOR_NOT_READY    → creator hasn't finished setup.
 *
 * Money rule: fan-facing tiles show what the FAN pays (approxFanUsd) — never
 * what the creator receives.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { Check, Lock, Plus, Radio, Send, X } from 'lucide-react';
import { BuyCoinsModal } from '@/components/payment/BuyCoinsModal';
import { GIFTS, type GiftDef } from '@/lib/liveEffects/catalog';
import { approxFanUsd } from '@/lib/money';
import { openPlusPaywall, usePlus } from '@/lib/plus';
import { track } from '@/lib/analytics';
import { haptic } from '@/utils/native';
import { useAuthStore } from '@/store/authStore';
import { GiftGlyph, Portrait, Threads } from './primitives';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

/** The four tiles that open the sheet. Everything else is behind "More gifts". */
const QUICK_IDS = ['rose', 'outfit', 'spotlight', 'crown'];

export type GiftSurface = 'profile' | 'reel' | 'dm' | 'replay';

export interface OffStageGiftSheetProps {
  open: boolean;
  onClose: () => void;
  /** CreatorProfile.id — what /api/threads/gift expects. */
  creatorId: string;
  /** User.id behind that profile — used for the follow-up note and self-gift guard. */
  creatorUserId: string;
  creatorName: string;
  creatorAvatarUrl?: string | null;
  surface: GiftSurface;
  postId?: string;
  conversationId?: string;
  /** When the creator is actually live the sheet refuses to be a second gifting path. */
  isLive?: boolean;
  liveStreamId?: string;
  onSent?: (gift: { giftType: string; threads: number; balance: number }) => void;
}

/** `plusOnly` is added to the catalog by the live-room lane; read it defensively. */
function isPlusOnly(g: GiftDef): boolean {
  return (g as unknown as { plusOnly?: boolean }).plusOnly === true;
}

function firstNameOf(name: string): string {
  return (name || '').trim().split(/\s+/)[0] || 'this creator';
}

export default function OffStageGiftSheet({
  open,
  onClose,
  creatorId,
  creatorUserId,
  creatorName,
  creatorAvatarUrl,
  surface,
  postId,
  conversationId,
  isLive,
  liveStreamId,
  onSent,
}: OffStageGiftSheetProps) {
  const router = useRouter();
  const reduce = useReducedMotion();
  const { plus } = usePlus();
  const storeUser = useAuthStore((s) => s.user);

  const [selected, setSelected] = useState<string>('outfit');
  const [expanded, setExpanded] = useState(false);
  const [balance, setBalance] = useState<number>(storeUser?.threadBalance ?? 0);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<{ giftType: string; threads: number } | null>(null);
  const [error, setError] = useState('');
  const [short, setShort] = useState<number | null>(null);
  const [showBuy, setShowBuy] = useState(false);
  const [note, setNote] = useState('');
  const [noteState, setNoteState] = useState<'idle' | 'sending' | 'sent'>('idle');

  const resumeRef = useRef<string | null>(null);
  const lastSendRef = useRef(0);
  const sheetRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<Element | null>(null);

  const first = firstNameOf(creatorName);
  const tiles = useMemo(() => {
    const quick = QUICK_IDS.map((id) => GIFTS.find((g) => g.id === id)).filter(Boolean) as GiftDef[];
    return expanded ? GIFTS : (quick.length === 4 ? quick : GIFTS.slice(0, 4));
  }, [expanded]);
  const gift = GIFTS.find((g) => g.id === selected) || GIFTS[0];
  const locked = isPlusOnly(gift) && !plus;

  // Keep the balance chip honest: seed from the identity snapshot, then refresh.
  useEffect(() => {
    if (!open) return;
    triggerRef.current = typeof document !== 'undefined' ? document.activeElement : null;
    setError('');
    setShort(null);
    setSent(null);
    setNote('');
    setNoteState('idle');
    if (storeUser?.threadBalance != null) setBalance(storeUser.threadBalance);
    useAuthStore.getState().fetchMe().catch(() => {});
    const t = setTimeout(() => sheetRef.current?.focus(), 30);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (storeUser?.threadBalance != null && !sending) setBalance(storeUser.threadBalance);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeUser?.threadBalance]);

  // Esc closes and hands focus back to whatever opened the sheet.
  const close = useCallback(() => {
    onClose();
    const t = triggerRef.current as HTMLElement | null;
    if (t && typeof t.focus === 'function') setTimeout(() => t.focus(), 0);
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') close(); }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, close]);

  const send = useCallback(async (giftId: string) => {
    const g = GIFTS.find((x) => x.id === giftId);
    if (!g) return;
    if (isPlusOnly(g) && !plus) { openPlusPaywall('halo'); return; }

    const now = Date.now();
    if (now - lastSendRef.current < 250) return;
    lastSendRef.current = now;

    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
    if (!token) { router.push('/auth/login'); return; }

    setSending(true);
    setError('');
    setShort(null);
    try {
      const res = await fetch(`${API_URL}/api/threads/gift`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          giftType: g.id,
          creatorId,
          surface,
          ...(postId ? { postId } : {}),
          ...(conversationId ? { conversationId } : {}),
        }),
      });

      if (res.ok) {
        const data = await res.json().catch(() => null);
        const newBalance = typeof data?.balance === 'number' ? data.balance : Math.max(0, balance - g.cost);
        setBalance(newBalance);
        setSent({ giftType: g.id, threads: g.cost });
        track('gift_sent', { surface, giftType: g.id, threads: g.cost });
        haptic(g.cost >= 500 ? 'heavy' : 'medium');
        onSent?.({ giftType: g.id, threads: g.cost, balance: newBalance });
        useAuthStore.getState().fetchMe().catch(() => {});
        return;
      }

      const body = await res.json().catch(() => null);
      const code: string = body?.code || body?.error?.code || '';
      const message: string = body?.error?.message || body?.message || '';
      const bal = Number(body?.balance ?? body?.error?.balance);
      const needed = Number(body?.needed ?? body?.error?.needed);

      // 402 is the contract; a 400 "Insufficient Threads balance" is today's
      // server. Both land on the same top-up row.
      if (res.status === 402 || code === 'INSUFFICIENT_THREADS' || /insufficient/i.test(message)) {
        const have = Number.isFinite(bal) ? bal : balance;
        const want = Number.isFinite(needed) ? needed : g.cost;
        setBalance(have);
        setShort(Math.max(1, want - have));
        resumeRef.current = g.id;
        return;
      }
      if (res.status === 403 && code === 'PLUS_REQUIRED') { openPlusPaywall('halo'); return; }
      if (code === 'SELF_GIFT') { setError("You can't send a gift to yourself."); return; }
      if (code === 'CREATOR_NOT_READY') { setError("This creator isn't set up for gifts yet."); return; }
      setError(message || 'That gift didn\u2019t send — nothing was charged.');
    } catch {
      setError('No connection — nothing was sent.');
    } finally {
      setSending(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [balance, conversationId, creatorId, plus, postId, router, surface, onSent]);

  // Top-up resumes the exact send that ran out of Threads.
  const onPurchased = useCallback((newBalance: number) => {
    setBalance(newBalance);
    setShowBuy(false);
    setShort(null);
    const resume = resumeRef.current;
    resumeRef.current = null;
    if (resume) setTimeout(() => { void send(resume); }, 120);
  }, [send]);

  async function sendNote() {
    const content = note.trim();
    if (!content || noteState === 'sending') return;
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
    if (!token) return;
    setNoteState('sending');
    try {
      const res = await fetch(`${API_URL}/api/messages/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ recipientId: creatorUserId, content }),
      });
      setNoteState(res.ok ? 'sent' : 'idle');
      if (!res.ok) setError("The note didn't send — your gift did.");
    } catch {
      setNoteState('idle');
      setError("The note didn't send — your gift did.");
    }
  }

  const sheetMotion = reduce
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } }
    : { initial: { y: '100%' }, animate: { y: 0 }, exit: { y: '100%' } };

  return (
    <>
      <AnimatePresence>
        {open && (
        <motion.div
          key="scrim"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={close}
          className="fixed inset-0 z-[90] bg-ink-950/70 backdrop-blur-[2px]"
          aria-hidden
        />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {open && (
        <motion.div
          key="sheet"
          ref={sheetRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label={`Send a gift to ${creatorName}`}
          {...sheetMotion}
          transition={{ type: 'spring', stiffness: 420, damping: 36 }}
          className="fixed inset-x-0 bottom-0 z-[91] mx-auto w-full max-w-[630px] rounded-t-4xl border-t border-white/10 bg-ink-900/95 backdrop-blur-2xl px-4 pt-2.5 pb-5 safe-area-pb outline-none"
          style={{ boxShadow: '0 -24px 60px -20px rgba(0,0,0,0.75)' }}
        >
          <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-white/15" aria-hidden />
          <button
            onClick={close}
            aria-label="Close"
            className="absolute right-3 top-3 flex h-11 w-11 items-center justify-center rounded-full text-tertiary hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>

          {/* ─── Live: there is never a second gifting path ─── */}
          {isLive ? (
            <div className="pb-2 pt-1">
              <div className="flex items-center gap-3">
                <Portrait src={creatorAvatarUrl} size={44} accent="#FF3040" ring />
                <div className="min-w-0">
                  <h4 className="font-display text-[19px] font-extrabold leading-tight text-white">
                    {first} is live
                  </h4>
                  <p className="text-[13px] text-secondary">Send it in the room — the whole room sees it.</p>
                </div>
              </div>
              <button
                onClick={() => { close(); router.push(liveStreamId ? `/stream/${liveStreamId}` : '/'); }}
                className="btn-couture mt-4 flex min-h-[48px] w-full items-center justify-center gap-2 !py-3 text-sm"
              >
                <Radio className="h-4 w-4" /> Go to the room
              </button>
            </div>
          ) : (
            <>
              {/* ─── Header + balance ─── */}
              <div className="flex items-start justify-between gap-3 pr-12">
                <div className="min-w-0">
                  <h4 className="font-display text-[19px] font-extrabold leading-tight text-white">
                    Send a gift anyway
                  </h4>
                  <p className="mt-0.5 text-[13px] leading-snug text-secondary">
                    Lands the second {first} is back. Shows on the wall now.
                  </p>
                </div>
                <button
                  onClick={() => setShowBuy(true)}
                  aria-label={`Your balance: ${balance.toLocaleString()} Threads. Buy more.`}
                  className="mt-0.5 flex min-h-[32px] shrink-0 items-center gap-1.5 rounded-full border border-gold-400/35 bg-gold-400/[0.08] px-3 text-[13px] font-bold text-gold-400"
                >
                  <Threads value={balance} />
                </button>
              </div>

              {sent ? (
                /* ─── Sent — confirmation, then the note that gets read on stage ─── */
                <div className="pt-4">
                  <div className="flex items-center gap-2.5 rounded-2xl border border-accent-green/25 bg-accent-green/[0.07] px-3.5 py-3">
                    <Check className="h-4 w-4 shrink-0 text-accent-green" />
                    <p className="text-[13px] font-semibold text-accent-green">
                      Sent. {first} sees it the moment they&rsquo;re back.
                    </p>
                  </div>

                  {noteState === 'sent' ? (
                    <p className="mt-3 text-center text-[13px] text-secondary">Note delivered. Nice touch.</p>
                  ) : (
                    <div className="mt-3">
                      <label htmlFor="gift-note" className="text-[11px] font-semibold uppercase tracking-[0.22em] text-tertiary">
                        Add a note
                      </label>
                      <input
                        id="gift-note"
                        value={note}
                        onChange={(e) => setNote(e.target.value.slice(0, 120))}
                        placeholder="Say something they can read on stage"
                        className="mt-1.5 w-full min-h-[48px] rounded-2xl border border-white/10 bg-white/[0.05] px-4 text-sm text-white placeholder:text-tertiary focus:border-gold-400/40 focus:outline-none"
                      />
                      <div className="mt-1.5 flex items-center justify-between">
                        <p className="text-[11px] text-tertiary">Goes to {first} as a message.</p>
                        <span className="text-[11px] tabular-nums text-decorative">{note.length}/120</span>
                      </div>
                      <div className="mt-2.5 flex gap-2">
                        <button onClick={close} className="btn-couture-ghost min-h-[44px] flex-1 !py-2.5 text-[13px]">
                          Done
                        </button>
                        <button
                          onClick={sendNote}
                          disabled={!note.trim() || noteState === 'sending'}
                          className="btn-couture min-h-[44px] flex-1 !py-2.5 text-[13px] disabled:opacity-40"
                        >
                          {noteState === 'sending' ? 'Sending…' : 'Send note'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <>
                  {/* ─── Tiles ─── */}
                  <div className="mt-3.5 grid grid-cols-4 gap-2">
                    {tiles.map((g) => {
                      const tileLocked = isPlusOnly(g) && !plus;
                      const isSel = g.id === selected;
                      return (
                        <button
                          key={g.id}
                          onClick={() => {
                            if (tileLocked) { openPlusPaywall('halo'); return; }
                            setSelected(g.id);
                            setShort(null);
                            setError('');
                            haptic('light');
                          }}
                          aria-label={`${g.label}, ${g.cost} threads, about ${approxFanUsd(g.cost).replace('≈', '')}${tileLocked ? ', Plus only' : ''}`}
                          aria-pressed={isSel}
                          className={`relative flex min-h-[86px] flex-col items-center justify-center gap-1 rounded-2xl border px-1 py-2.5 transition-colors ${
                            isSel
                              ? 'border-gold-400/55 bg-gold-400/[0.10]'
                              : 'border-white/[0.08] bg-white/[0.035] hover:border-white/20'
                          }`}
                        >
                          {tileLocked && (
                            <span className="absolute right-1.5 top-1.5 flex items-center gap-0.5 rounded bg-gold-400 px-1 py-[1px] text-[11px] font-extrabold leading-none text-[#2A1804]">
                              <Lock className="h-2.5 w-2.5" /> PLUS
                            </span>
                          )}
                          <GiftGlyph id={g.id} className="h-6 w-6" />
                          <span className="text-[11px] font-semibold text-primary">{g.label}</span>
                          <span className="flex items-center gap-1 text-[11px] font-bold text-gold-400">
                            <Threads value={g.cost} glyph={9} />
                          </span>
                          <span className="text-[11px] text-tertiary">{approxFanUsd(g.cost)}</span>
                        </button>
                      );
                    })}
                  </div>

                  <button
                    onClick={() => setExpanded((v) => !v)}
                    className="mt-2 min-h-[44px] w-full text-[11px] font-semibold uppercase tracking-[0.22em] text-tertiary hover:text-white"
                  >
                    {expanded ? 'Fewer gifts' : 'More gifts'}
                  </button>

                  {/* ─── Short balance — text, never color alone ─── */}
                  {short != null && (
                    <div role="status" className="mt-1 rounded-2xl border border-brand-500/35 bg-brand-500/[0.08] px-3.5 py-3">
                      <p className="text-[13px] font-bold text-brand-400">
                        {short.toLocaleString()} short for one {gift.label}
                      </p>
                      <p className="mt-0.5 text-[11px] text-secondary">Top up and this gift sends itself.</p>
                      <button
                        onClick={() => setShowBuy(true)}
                        className="btn-couture mt-2.5 flex min-h-[44px] w-full items-center justify-center gap-1.5 !py-2.5 text-[13px]"
                      >
                        <Plus className="h-3.5 w-3.5" /> Add Threads &amp; send
                      </button>
                    </div>
                  )}

                  {error && <p className="mt-2 text-[13px] font-medium text-live">{error}</p>}

                  {/* ─── The one gold CTA ─── */}
                  <button
                    onClick={() => (locked ? openPlusPaywall('halo') : send(gift.id))}
                    disabled={sending}
                    className="btn-couture mt-2.5 flex min-h-[52px] w-full items-center justify-center gap-2 !py-3 text-[15px] disabled:opacity-50"
                  >
                    {locked ? (
                      <><Lock className="h-4 w-4" /> Unlock {gift.label} with Plus</>
                    ) : sending ? (
                      'Sending…'
                    ) : (
                      <>
                        <Send className="h-4 w-4" /> Send a {gift.label}
                        <span className="font-semibold opacity-75">· {approxFanUsd(gift.cost)}</span>
                      </>
                    )}
                  </button>
                  <p className="mt-2 text-center text-[11px] text-tertiary">
                    Add a note after — they read these on stage.
                  </p>
                </>
              )}
            </>
          )}
        </motion.div>
        )}
      </AnimatePresence>

      <BuyCoinsModal
        open={showBuy}
        onClose={() => setShowBuy(false)}
        currentBalance={balance}
        onPurchased={onPurchased}
      />
    </>
  );
}
