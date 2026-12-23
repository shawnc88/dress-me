import { useState } from 'react';
import { GlassBottomSheet } from './GlassBottomSheet';
import { Check } from 'lucide-react';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

const REASONS = [
  { id: 'harassment', label: 'Harassment or bullying' },
  { id: 'explicit', label: 'Explicit or sexual content' },
  { id: 'illegal', label: 'Illegal activity' },
  { id: 'spam', label: 'Spam or scam' },
  { id: 'other', label: 'Other' },
] as const;

interface ReportSheetProps {
  open: boolean;
  onClose: () => void;
  targetUserId?: string;
  targetCreatorId?: string;
  targetStreamId?: string;
  targetReelId?: string;
  targetName?: string;
  /** Fired after a successful block so the caller can remove the creator's content from the feed instantly. */
  onBlocked?: (info: { creatorId?: string; userId?: string }) => void;
}

export function ReportSheet({ open, onClose, targetUserId, targetCreatorId, targetStreamId, targetReelId, targetName, onBlocked }: ReportSheetProps) {
  const [reason, setReason] = useState<string | null>(null);
  const [details, setDetails] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [blocking, setBlocking] = useState(false);

  async function handleSubmit() {
    if (!reason) return;
    const token = localStorage.getItem('token');
    if (!token) return;

    setSubmitting(true);
    try {
      await fetch(`${API_URL}/api/moderation/report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          targetUserId: targetUserId || undefined,
          targetCreatorId: targetCreatorId || undefined,
          targetStreamId: targetStreamId || undefined,
          targetReelId: targetReelId || undefined,
          reason,
          details: details || undefined,
        }),
      });
      setSubmitted(true);
    } catch {
      // Still show success to not reveal moderation status
      setSubmitted(true);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleBlock() {
    if (!targetUserId && !targetCreatorId) return;
    const token = localStorage.getItem('token');
    if (!token) return;

    setBlocking(true);
    try {
      await fetch(`${API_URL}/api/moderation/block`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          userId: targetUserId || undefined,
          creatorId: targetCreatorId || undefined,
          reason: reason || undefined,
        }),
      });
      // Remove their content from the feed instantly (App Store Guideline 1.2).
      onBlocked?.({ creatorId: targetCreatorId, userId: targetUserId });
    } catch {}
    setBlocking(false);
    onClose();
  }

  function handleClose() {
    setReason(null);
    setDetails('');
    setSubmitted(false);
    onClose();
  }

  return (
    <GlassBottomSheet open={open} onClose={handleClose} title={submitted ? undefined : 'Report'} locked={submitting || blocking} maxHeight="85vh">
      {submitted ? (
        <div className="py-3">
          <h2 className="t-h2 text-primary">Report sent</h2>
          <p className="mt-1.5 text-body text-secondary">We&apos;ll review this within 24 hours.</p>
          <button type="button" onClick={handleClose} className="q-btn q-btn-lg q-btn-quiet mt-5 w-full">Done</button>
        </div>
      ) : (
        <>
          <p id="report-why" className="text-body text-secondary">
            Why are you reporting {targetName ? `@${targetName}` : 'this'}?
          </p>

          <div role="radiogroup" aria-labelledby="report-why" className="mt-1">
            {REASONS.map((r) => (
              <button
                key={r.id}
                type="button"
                role="radio"
                aria-checked={reason === r.id}
                onClick={() => setReason(r.id)}
                className="flex min-h-[48px] w-full items-center justify-between gap-3 border-t border-hairline text-left text-chat text-primary first:border-t-0 active:opacity-60"
              >
                {r.label}
                {reason === r.id && <Check aria-hidden className="h-5 w-5 flex-none text-gold-400" strokeWidth={2.4} />}
              </button>
            ))}
          </div>

          {reason === 'other' && (
            <>
              <label htmlFor="report-details" className="mb-1.5 mt-2 block text-label text-secondary">What happened?</label>
              <textarea
                id="report-details"
                value={details}
                onChange={(e) => setDetails(e.target.value)}
                maxLength={1000}
                rows={3}
                className="input-field resize-none !bg-ink-950"
              />
            </>
          )}

          <button
            type="button"
            onClick={handleSubmit}
            disabled={!reason || submitting}
            aria-busy={submitting || undefined}
            className="q-btn q-btn-lg q-btn-gold mt-4 w-full"
          >
            {submitting ? 'Sending' : 'Send report'}
          </button>

          {(targetUserId || targetCreatorId) && (
            <button type="button" onClick={handleBlock} disabled={blocking} aria-busy={blocking || undefined} className="q-btn q-btn-lg q-btn-quiet mt-3 w-full">
              {blocking ? 'Blocking' : targetName ? `Block @${targetName}` : 'Block this person'}
            </button>
          )}
        </>
      )}
    </GlassBottomSheet>
  );
}
