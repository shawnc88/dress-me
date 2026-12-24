import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { GlassBottomSheet } from '@/components/ui/GlassBottomSheet';
import { apiFetch } from '@/utils/api';
import { getStoredUser } from '@/utils/authUser';
import { isNative } from '@/utils/platform';

/** The server sends this only while creators are asked for ID (server/src/services/payoutIdCheck.ts). */
export interface IdCheck {
  state: 'needed' | 'open' | 'processing' | 'failed' | 'no_tries' | 'full' | 'refused' | 'passed';
  reason: string | null;
  triesLeft: number;
}

const SELFIE = "Stripe couldn't match your selfie with the photo on your ID. Find good light, take off sunglasses and look straight at the camera.";
const PHOTO = "Stripe couldn't read your ID well enough. Lay it flat in good light, with the whole ID in the picture.";
/** Stripe's codes in our words. Anything new gets the last line. */
const REASONS: Record<string, string> = {
  consent_declined: "That's fine, and it didn't use up a try.",
  document_expired: 'That ID is out of date. Use one that still counts today.',
  document_type_not_supported: "Stripe can't use that kind of ID. Try a passport, a driver's license or a national ID card.",
  document_unverified_other: PHOTO,
  country_not_supported: "Stripe can't check IDs from that country yet. A person can help you another way.",
  device_not_supported: "The camera didn't work there. Open bewithme.live on another phone and try from your Earnings page.",
  selfie_document_missing_photo: 'That ID has no clear photo of you. Use one that does.',
  selfie_face_mismatch: SELFIE,
  selfie_manipulated: SELFIE,
  selfie_unverified_other: SELFIE,
};
const reasonOf = (code: string | null) => (code && REASONS[code]) || "The check didn't work this time. It may not be your fault.";

/** Where another go with the same ID would end the same way, or nothing went wrong, a count of tries is no help. */
const NEXT: Record<string, string> = {
  consent_declined: 'If you change your mind, tap the button.',
  country_not_supported: 'Have an ID from another country? Tap the button to use that one.',
};

const Mail = () => <a href="mailto:support@bewithme.live" className="text-primary underline underline-offset-2">support@bewithme.live</a>;

// ─── What they typed, kept while they are away at Stripe ──────────────────

const DRAFT = 'payoutDraft';
export interface PayoutDraft { method: string; handle: string }

/** For this tab only, and only for the person who typed it. */
export const payoutDraft = {
  save(d: PayoutDraft) {
    try { sessionStorage.setItem(DRAFT, JSON.stringify({ ...d, userId: getStoredUser()?.id })); } catch {}
  },
  read(): PayoutDraft | null {
    try {
      const d = JSON.parse(sessionStorage.getItem(DRAFT) || 'null');
      return d && d.userId === getStoredUser()?.id ? d : null;
    } catch { return null; }
  },
  clear() { try { sessionStorage.removeItem(DRAFT); } catch {} },
};

/** Stripe may know more than we do. After a failed try too: they may have gone back there. */
const waiting = (c?: IdCheck) => c?.state === 'open' || c?.state === 'processing' || c?.state === 'failed';

/** Asks how the check went when they come back, and every few seconds while Stripe is looking. */
export function useIdCheck(check: IdCheck | undefined, onChange: (c: IdCheck | undefined) => void) {
  const change = useRef(onChange);
  change.current = onChange;
  const state = check?.state;
  const on = waiting(check);
  useEffect(() => {
    if (!on) return;
    let live = true;
    const ask = () => {
      if (document.hidden) return;
      apiFetch<{ idCheck: IdCheck | null }>('/api/threads/payout-check/refresh', { method: 'POST' })
        .then((r) => { if (live) change.current(r.idCheck ?? undefined); })
        .catch(() => {});
    };
    ask();
    document.addEventListener('visibilitychange', ask);
    const t = state === 'processing' ? setInterval(ask, 8000) : undefined;
    return () => { live = false; clearInterval(t); document.removeEventListener('visibilitychange', ask); };
  }, [on, state]);
}

/** True when asking for a payout can't work until a person at Be With Me has helped. */
export const needsSupport = (c?: IdCheck) => c?.state === 'refused' || c?.state === 'no_tries' || c?.state === 'full';

/** Where the ID check stands, in the Get paid section. */
export function IdCheckNote({ check, back }: { check: IdCheck; back: boolean }) {
  if (check.state === 'needed') return <p className="pt-4 text-body text-secondary">We check your ID once before we pay you. It takes a few minutes.</p>;
  if (check.state === 'passed' && !back) return null;
  const [title, detail] = {
    open: ["Your ID check isn't finished", 'Tap the button to carry on where you left off.'],
    processing: ['Stripe is checking your ID', 'This usually takes a few minutes. You can leave and come back. Your money is safe here.'],
    failed: [check.reason === 'consent_declined' ? "You said no to Stripe's check" : "Your ID check didn't go through", reasonOf(check.reason)],
    no_tries: ["Your ID check didn't go through", "That was the last try here, and it may not be your fault. A person can help you another way. Your money is safe."],
    full: ["We can't start more ID checks this month", "It's not about you: we can only do so many each month. A person can help you sooner. Your money is safe."],
    refused: ["We can't pay you yet", check.reason === 'under_supported_age'
      ? "Stripe couldn't check your ID because of your age. You need to be 18 or over to be paid. If you are, write to us and a person will look at it."
      : 'You need to be 18 or over to be paid. Was your ID read wrong? Write to us and a person will look at it.'],
    passed: ['Your ID is checked', 'Tap the button to send us your payout request. You won\'t be asked for ID again.'],
  }[check.state];
  return (
    <div role="status" className="mt-5 rounded-2xl bg-ink-900 p-4">
      <p className="t-name">{title}</p>
      <p className="mt-1 text-body text-secondary">{detail}</p>
      {check.state === 'failed' && <p className="mt-1 text-body text-secondary">{NEXT[check.reason ?? ''] ?? `You have ${check.triesLeft} ${check.triesLeft === 1 ? 'try' : 'tries'} left. Tap the button to try again.`} Or write to <Mail />.</p>}
      {needsSupport(check) && (
        <>
          <a href="mailto:support@bewithme.live" className="q-btn q-btn-lg q-btn-gold mt-4 w-full">Email support</a>
          <p className="mt-2.5 text-center text-body text-secondary">support@bewithme.live</p>
        </>
      )}
    </div>
  );
}

/** Says what is collected and by whom, before anyone is sent to Stripe. */
export function IdCheckSheet({ open, onClose, onChange }: { open: boolean; onClose: () => void; onChange: (c: IdCheck) => void }) {
  const [going, setGoing] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (open) setError(''); }, [open]);

  async function go() {
    if (going) return;
    setGoing(true);
    setError('');
    try {
      const r = await apiFetch<{ idCheck: IdCheck; url?: string }>('/api/threads/payout-check/start', { method: 'POST' });
      // The same way the app opens card payments. Stripe's ID page is not on the app's own list of
      // sites (capacitor.config.ts), so the iPhone app hands it to the phone's browser and stays here.
      if (r.url) window.location.href = r.url;
      onChange(r.idCheck);
      onClose();
    } catch (e: any) {
      setError(e?.statusCode && e.statusCode < 500 ? e.message : "The ID check didn't open. Your money is safe. Try again in a few minutes.");
    }
    setGoing(false);
  }

  return (
    <GlassBottomSheet open={open} onClose={() => { if (!going) onClose(); }} locked={going} title="First, check your ID" maxHeight="86vh">
      <p className="text-body text-secondary">
        Stripe, the company that handles our payments, will ask for a photo of your government ID and a selfie, and check that they match.
        Stripe collects the pictures and what is written on your ID. We keep only the result.
      </p>
      <p className="pt-3 text-body text-secondary">
        <Link href="/privacy" className="text-primary underline underline-offset-2">Read our Privacy page</Link>
      </p>
      <p className="pt-3 text-body text-secondary">
        You do this once. What you typed stays here{isNative() ? '. It opens in your browser, so come back to this app when you are done' : ''}.
      </p>
      {error && <p role="alert" className="pt-3 text-body text-live">{error}</p>}
      <button type="button" onClick={go} aria-busy={going || undefined} className="q-btn q-btn-lg q-btn-gold mt-5 w-full">{going ? 'Opening Stripe' : 'I agree, go to Stripe'}</button>
      <p className="pt-4 text-body text-secondary">Can&apos;t or don&apos;t want to use a face check? Write to <Mail /> and a person will help you another way.</p>
    </GlassBottomSheet>
  );
}
