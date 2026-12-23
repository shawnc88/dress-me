import { useState, useEffect, useCallback, useRef } from 'react';
import { BirthDateSheet } from '@/components/age/BirthDateSheet';
import { GlassBottomSheet } from '@/components/ui/GlassBottomSheet';
import { ageStepFor, type AgeStep } from '@/lib/birthDate';
import { apiFetch } from '@/utils/api';

interface SuiteInviteModalProps {
  streamId: string;
  isOpen: boolean;
  onAccept: () => void;
  onDecline: () => void;
  expiresAt: string;
}

export function SuiteInviteModal({ streamId, isOpen, onAccept, onDecline, expiresAt }: SuiteInviteModalProps) {
  const [timeLeft, setTimeLeft] = useState(0);
  const [responding, setResponding] = useState(false);
  const [expired, setExpired] = useState(false);
  const [error, setError] = useState('');
  const [age, setAge] = useState<AgeStep | null>(null);
  const close = useRef(onDecline);
  close.current = onDecline;

  useEffect(() => {
    if (!isOpen || !expiresAt) return;
    setExpired(false);
    const interval = setInterval(() => {
      const remaining = Math.max(0, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000));
      setTimeLeft(remaining);
      if (remaining <= 0) {
        clearInterval(interval);
        setExpired(true);
      }
    }, 1000);
    return () => clearInterval(interval);
  }, [isOpen, expiresAt]);

  // Say that it ended for a few seconds, then close. Not behind the birth date
  // question: someone who was answering it reads this when they are done.
  useEffect(() => {
    if (!expired || age) return;
    const timer = setTimeout(() => close.current(), 4000);
    return () => clearTimeout(timer);
  }, [expired, age]);

  const handleAccept = useCallback(async () => {
    setResponding(true);
    setError('');
    try {
      await apiFetch(`/api/streams/${streamId}/suite/respond`, {
        method: 'POST',
        body: JSON.stringify({ accept: true }),
      });
      onAccept();
    } catch (err: any) {
      const step = ageStepFor(err?.code);
      if (step) setAge(step);
      else setError(err.message || "That didn't work. Try again.");
    } finally {
      setResponding(false);
    }
  }, [streamId, onAccept]);

  const handleDecline = useCallback(async () => {
    setResponding(true);
    try {
      await apiFetch(`/api/streams/${streamId}/suite/respond`, {
        method: 'POST',
        body: JSON.stringify({ accept: false }),
      });
    } catch {} // already ended, or no connection: it runs out by itself
    setResponding(false);
    onDecline();
  }, [streamId, onDecline]);

  const minutes = Math.floor(timeLeft / 60);
  const seconds = timeLeft % 60;

  // One sheet at a time: the invite waits behind the question. An answer under 18 has already ended it.
  if (age && isOpen) {
    return <BirthDateSheet step={age} doing="go on camera" onClose={(under) => { setAge(null); if (under) onDecline(); }} onDone={() => { setAge(null); if (!expired) handleAccept(); }} />;
  }

  return (
    <GlassBottomSheet open={isOpen} onClose={handleDecline} locked={responding} title={expired ? 'This invite has ended' : "You're invited on camera"}>
      {expired ? (
        <p role="status" className="pb-2 text-body text-secondary">You can keep watching from here.</p>
      ) : (
        <>
          <p className="text-body text-secondary">Everyone in the show will see and hear you, next to the host. Your camera and microphone turn on when you join. The show may be recorded.</p>
          <p className="pt-2 text-body tabular-nums text-secondary">
            {timeLeft > 0 && `Open for ${minutes}:${seconds.toString().padStart(2, '0')}`}&nbsp;
          </p>
          {error && <p role="alert" className="pt-1 text-body text-live">{error}</p>}
          <div className="mt-3 flex gap-2">
            <button type="button" onClick={handleDecline} disabled={responding} className="q-btn q-btn-lg q-btn-quiet flex-1">Not now</button>
            <button type="button" onClick={handleAccept} disabled={responding} aria-busy={responding || undefined} className="q-btn q-btn-lg q-btn-gold flex-1">
              {responding ? 'Joining' : 'Join'}
            </button>
          </div>
        </>
      )}
    </GlassBottomSheet>
  );
}

/** A whole screen of words for when the camera room can't be shown. */
export function SuiteNotice({ title, detail, action, other }: {
  title: string;
  detail?: string;
  action?: { label: string; onClick: () => void };
  other?: { label: string; onClick: () => void };
}) {
  return (
    <div role={action || other ? 'alert' : 'status'} className="fixed inset-0 z-10 mx-auto flex max-w-[430px] flex-col justify-center bg-ground px-4">
      <h1 className="t-h1 text-primary">{title}</h1>
      {detail && <p className="mt-2 text-body text-secondary">{detail}</p>}
      {(action || other) && (
        <div className="mt-6 flex gap-2">
          {other && <button type="button" onClick={other.onClick} className="q-btn q-btn-lg q-btn-quiet flex-1">{other.label}</button>}
          {action && <button type="button" onClick={action.onClick} className="q-btn q-btn-lg q-btn-gold flex-1">{action.label}</button>}
        </div>
      )}
    </div>
  );
}
