/**
 * Send a gift when the creator is not live: from a profile, a clip or a
 * message thread. While they are live it only points to the room, so there is
 * never a second way to send.
 *
 * POST /api/threads/gift { giftType, creatorId, surface, postId?, conversationId? }
 *   402 INSUFFICIENT_THREADS: top up here, then the same send goes on.
 *   403 PLUS_REQUIRED: the Plus paywall. 400 SELF_GIFT, CREATOR_NOT_READY.
 *
 * Dollar figures are what the sender pays, never what the creator receives.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { createPortal } from 'react-dom';
import { BuyCoinsModal, packFor } from '@/components/payment/BuyCoinsModal';
import { Face } from '@/components/ui/Face';
import { GlassBottomSheet } from '@/components/ui/GlassBottomSheet';
import { isIAPAvailable } from '@/services/iap';
import { goSignIn } from '@/lib/signIn';
import { CURRENCY, currencyAmount } from '@/lib/currency';
import { GIFTS, giftWords, type GiftDef } from '@/lib/liveEffects/catalog';
import { approxFanUsd } from '@/lib/money';
import { openPlusPaywall, usePlus } from '@/lib/plus';
import { track } from '@/lib/analytics';
import { GiftTurntable } from '@/components/touch';
import { postGift } from '@/lib/giftSend';
import { useSendGuard, type OnSend } from '@/lib/touch/useSendGuard';
import { haptic } from '@/utils/native';
import { useAuthStore } from '@/store/authStore';
import { GiftHalo } from '@/components/touch/ThrowCue';
import { GiftShow, type ShowHandle } from '@/components/spectacle/GiftShow';
import { GiftArt } from './GiftArt';
import { pageRoot } from './primitives';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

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
  creatorUsername?: string | null;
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
  creatorUsername,
  surface,
  postId,
  conversationId,
  isLive,
  liveStreamId,
  onSent,
}: OffStageGiftSheetProps) {
  const router = useRouter();
  const { plus } = usePlus();
  const storeUser = useAuthStore((s) => s.user);

  const [selected, setSelected] = useState<string>('');
  const [balance, setBalance] = useState<number>(storeUser?.threadBalance ?? 0);
  const { guard, view } = useSendGuard(creatorId);
  const sending = !!view.pending;
  const [sent, setSent] = useState<{ giftType: string; threads: number; before: boolean } | null>(null);
  const [error, setError] = useState('');
  const [short, setShort] = useState<number | null>(null);
  const [showBuy, setShowBuy] = useState(false);
  const [note, setNote] = useState('');
  const [noteState, setNoteState] = useState<'idle' | 'sending' | 'sent'>('idle');

  /** Set only by "Add and send". Anything else the fan does with the sheet calls it off. */
  const resumeRef = useRef<string | null>(null);

  // Paying in a browser leaves this page, and this sheet with it, so there the button promises only the coins.
  const sendsAfter = isIAPAvailable();

  const first = firstNameOf(creatorName);
  const gift = GIFTS.find((g) => g.id === selected);

  // Keep the balance chip honest: seed from the identity snapshot, then refresh.
  useEffect(() => {
    if (!open) return;
    setSelected('');
    setError('');
    setShort(null);
    setSent(null);
    setNote('');
    setNoteState('idle');
    if (storeUser?.threadBalance != null) setBalance(storeUser.threadBalance);
    useAuthStore.getState().fetchMe().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (storeUser?.threadBalance != null && !sending) setBalance(storeUser.threadBalance);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeUser?.threadBalance]);

  const close = () => { resumeRef.current = null; onClose(); };

  /** Only the guard calls this. `failed` means the server refused; anything unclear is `unknown`. */
  const performSend = useCallback<OnSend>(async ({ attemptId, giftId }) => {
    const g = GIFTS.find((x) => x.id === giftId);
    const token = localStorage.getItem('token');
    if (!g || !token) return 'failed';
    setError('');
    setShort(null);

    const { result, status, data } = await postGift({
      giftType: g.id,
      creatorId,
      surface,
      attemptId,
      ...(postId ? { postId } : {}),
      ...(conversationId ? { conversationId } : {}),
    }, token);

    if (result === 'unknown') {
      useAuthStore.getState().fetchMe().catch(() => {});
      return result;
    }
    if (result === 'sent') {
      const newBalance = typeof data?.balance === 'number' ? data.balance : Math.max(0, balance - g.cost);
      setBalance(newBalance);
      setSent({ giftType: g.id, threads: g.cost, before: !!data?.duplicate });
      if (!data?.duplicate) track('gift_sent', { surface, giftType: g.id, threads: g.cost });
      haptic(g.cost >= 500 ? 'heavy' : 'medium');
      onSent?.({ giftType: g.id, threads: g.cost, balance: newBalance });
      useAuthStore.getState().fetchMe().catch(() => {});
      return result;
    }

    const code: string = data?.code || data?.error?.code || '';
    const message: string = data?.error?.message || data?.message || '';
    const bal = Number(data?.balance ?? data?.error?.balance);
    const needed = Number(data?.needed ?? data?.error?.needed);

    // 402 is the contract; a 400 "Insufficient Threads balance" is today's
    // server. Both land on the same top-up row.
    if (status === 402 || code === 'INSUFFICIENT_THREADS' || /insufficient/i.test(message)) {
      const have = Number.isFinite(bal) ? bal : balance;
      const want = Number.isFinite(needed) ? needed : g.cost;
      setBalance(have);
      setShort(Math.max(1, want - have));
    } else if (status === 403 && code === 'PLUS_REQUIRED') openPlusPaywall('halo');
    else if (code === 'SELF_GIFT') setError("You can't send a gift to yourself.");
    else if (code === 'CREATOR_NOT_READY') setError("This creator isn't set up for gifts yet.");
    else setError(message || "That didn't send. Nothing was charged.");
    return result;
  }, [balance, conversationId, creatorId, postId, surface, onSent]);

  const send = useCallback((giftId: string) => {
    const g = GIFTS.find((x) => x.id === giftId);
    if (!g) return true;
    if (isPlusOnly(g) && !plus) { openPlusPaywall('halo'); return true; }
    if (!localStorage.getItem('token')) { goSignIn(); return true; }
    return guard.run({ giftId: g.id, label: g.label, quantity: 1, total: g.cost }, performSend);
  }, [guard, performSend, plus]);

  // Top-up resumes the exact send that ran out of Threads.
  const onPurchased = useCallback((newBalance: number) => {
    setBalance(newBalance);
    setShowBuy(false);
    setShort(null);
    const resume = resumeRef.current;
    resumeRef.current = null;
    // Just refused, the guard may still be resting. Wait for it, a few seconds at most.
    const go = (tries: number) => { if (resume && !send(resume) && tries > 0) setTimeout(() => go(tries - 1), 250); };
    go(12);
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
      if (!res.ok) setError("The note didn't send, but your gift did.");
    } catch {
      setNoteState('idle');
      setError("The note didn't send, but your gift did.");
    }
  }

  // The server said yes, and it was not one it already had: celebrate once, above the card.
  const party = !!sent && !sent.before && open;
  const [settled, setSettled] = useState(false);
  useEffect(() => { setSettled(false); if (!party) return; const t = setTimeout(() => setSettled(true), 1200); return () => clearTimeout(t); }, [party]);

  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;

  const about = (threads: number) => approxFanUsd(threads).replace('≈', 'about ');
  const title = isLive ? `${first} is live` : sent ? 'Sent' : `Gifts for ${first}`;

  return (
    <>
      {createPortal(
        <div className="relative z-[70]">
          {/* Buying takes this sheet's place, then hands back to it. */}
          <GlassBottomSheet open={open && !showBuy} onClose={close} title={title} maxHeight="92vh" locked={sending || noteState === 'sending'}>
            {isLive ? (
              <>
                <div className="flex items-center gap-3 pb-1 pt-1">
                  <Face hueKey={creatorUsername} name={creatorName} src={creatorAvatarUrl} size={52} live />
                  <p className="min-w-0 flex-1 text-body text-secondary">Send it in the room, where {first} sees it right away.</p>
                </div>
                <button type="button" onClick={() => { close(); router.push(liveStreamId ? `/stream/${liveStreamId}` : '/'); }} className="q-btn q-btn-lg q-btn-gold mt-4 w-full">
                  Go to the room
                </button>
              </>
            ) : sent ? (
              <>
                <div role="status" className="flex items-center gap-4">
                  <GiftArt id={sent.giftType} size={88} />
                  <p className="min-w-0 flex-1 text-body text-secondary">
                    {sent.before
                      ? `Your first try had already gone through. ${first} got ${giftWords(sent.giftType, 1)} from you, and you paid once.`
                      : `${first} gets ${giftWords(sent.giftType, 1)} from you.`} You have {currencyAmount(balance)} left.
                  </p>
                </div>
                {noteState === 'sent' ? (
                  <>
                    <p role="status" className="pt-3 text-body text-secondary">Your note is in {first}&apos;s messages.</p>
                    <button type="button" onClick={close} className="q-btn q-btn-lg q-btn-quiet mt-3 w-full">Done</button>
                  </>
                ) : (
                  <>
                    <label htmlFor="gift-note" className="mt-3 block text-body font-[650]">Add a note</label>
                    <input
                      id="gift-note"
                      value={note}
                      readOnly={party && !settled}
                      onChange={(e) => setNote(e.target.value.slice(0, 120))}
                      placeholder={`Goes to ${first} as a message`}
                      className="mt-1.5 h-[52px] w-full rounded-2xl bg-ink-800 px-4 text-chat text-primary placeholder:text-tertiary focus:outline-none"
                    />
                    {error && <p role="alert" className="pt-2 text-body text-live">{error}</p>}
                    <div className="mt-3 flex gap-2">
                      <button type="button" onClick={close} className="q-btn q-btn-lg q-btn-quiet flex-1">Done</button>
                      <button type="button" onClick={sendNote} disabled={!note.trim() || (party && !settled) || noteState === 'sending'} className="q-btn q-btn-lg q-btn-gold flex-1">
                        {noteState === 'sending' ? 'Sending' : 'Send note'}
                      </button>
                    </div>
                  </>
                )}
              </>
            ) : (
              <>
                <div className="flex items-center justify-between gap-3">
                  <p className="text-body tabular-nums text-secondary">You have {currencyAmount(balance)}</p>
                  <button type="button" onClick={() => { resumeRef.current = null; setShowBuy(true); }} aria-label={`Add ${CURRENCY.many}`} className="q-btn q-btn-sm q-btn-quiet flex-none">Add</button>
                </div>
                <div role="group" aria-label="Choose a gift" className="mt-2 grid grid-cols-4 gap-1">
                  {GIFTS.map((g) => {
                    const tileLocked = isPlusOnly(g) && !plus;
                    const isSel = g.id === selected;
                    return (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => {
                          if (tileLocked) { openPlusPaywall('halo'); return; }
                          resumeRef.current = null;
                          setSelected(g.id);
                          setShort(null);
                          setError('');
                          haptic('light');
                        }}
                        aria-label={tileLocked ? `${g.label}, for Plus members` : `${g.label}, ${currencyAmount(g.cost)}, ${about(g.cost)}`}
                        aria-pressed={isSel}
                        className={`flex min-w-0 flex-col items-center rounded-2xl px-1 pb-2 pt-1.5 text-center active:opacity-60 ${isSel ? 'bg-ink-800' : ''}`}
                        style={{ boxShadow: isSel ? 'inset 0 0 0 2px #F5C044' : undefined }}
                      >
                        <GiftArt id={g.id} size={56} />
                        <span className="mt-1 block max-w-full truncate text-body font-[650]">{g.label}</span>
                        <span className="block text-label tabular-nums text-secondary">{tileLocked ? 'Plus' : g.cost.toLocaleString()}</span>
                      </button>
                    );
                  })}
                </div>

                {/* Its room is kept from the start: the sheet must not grow under a finger that is picking. */}
                <div className="flex items-center justify-center pt-2" style={{ height: 104 }}>
                  {gift ? <div className="relative"><GiftHalo id={gift.id} /><GiftTurntable key={gift.id} giftId={gift.id} label={gift.label} size={96} sway /></div>
                    : <p className="text-body text-secondary">Pick a gift</p>}
                </div>

                {view.warning && !sending && (
                  <div role="alert" className="flex items-center gap-2 pt-2 text-body text-live">
                    <p className="min-w-0 flex-1">We couldn&apos;t confirm your {view.warning.label}. Check what you have. Sending the same gift again won&apos;t charge you twice.</p>
                    <button type="button" onClick={() => guard.dismiss()} aria-label="OK, hide this message" className="q-btn q-btn-sm q-btn-quiet flex-none">OK</button>
                  </div>
                )}
                {error && <p role="alert" className="pt-2 text-body text-live">{error}</p>}

                {short != null && gift ? (
                  <>
                    <p role="status" className="pt-3 text-body text-secondary">
                      You need {short.toLocaleString()} more {short === 1 ? CURRENCY.one : CURRENCY.many} for {giftWords(gift.id, 1)}.
                    </p>
                    <button type="button" onClick={() => { resumeRef.current = sendsAfter ? gift.id : null; setShowBuy(true); }} className="q-btn q-btn-lg q-btn-gold mt-3 w-full">Add {CURRENCY.many}{sendsAfter ? ' and send' : ''}</button>
                  </>
                ) : (
                  <button type="button" onClick={() => gift && send(gift.id)} disabled={!gift || sending} aria-busy={sending || undefined} className="q-btn q-btn-lg q-btn-gold mt-3 w-full !flex-col !gap-0">
                    {!gift ? 'Pick a gift' : sending ? 'Sending' : (
                      <>
                        <span className="block leading-5">Send {gift.label}</span>
                        <span className="block text-label font-medium tabular-nums leading-4">{currencyAmount(gift.cost)}, {about(gift.cost)}</span>
                      </>
                    )}
                  </button>
                )}
              </>
            )}
          </GlassBottomSheet>
          {party && <SentShow type={sent!.giftType} host={first} />}
        </div>,
        pageRoot(),
      )}

      <BuyCoinsModal
        open={showBuy}
        onClose={() => { resumeRef.current = null; setShowBuy(false); }}
        currentBalance={balance}
        onPurchased={onPurchased}
        packId={short != null ? packFor(short) : undefined}
      />
    </>
  );
}

/** Over the page, above the card, and never in the way of a finger. */
function SentShow({ type, host }: { type: string; host: string }) {
  const show = useRef<ShowHandle>(null), [room, setRoom] = useState(0);
  useEffect(() => { const card = document.querySelector('[role="dialog"]')?.getBoundingClientRect(), H = window.innerHeight; setRoom(card && card.top > 200 && card.top < H ? Math.min(card.top, H - card.height) : H * 0.56); }, []);
  useEffect(() => { if (room) show.current?.push({ id: `sent ${Date.now()}`, type, count: 1, total: 0, giver: 'You', who: 'you', you: true }); }, [room, type]);
  if (!room) return null;
  const size = Math.min(200, room * 0.42);
  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-[80] mx-auto max-w-[480px] [&_*]:!pointer-events-none" style={{ height: room }}>
      <GiftShow ref={show} host={host} solo={{ size, y: room * 0.42, stay: false, banner: true }} />
    </div>
  );
}
