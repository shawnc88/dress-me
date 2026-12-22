import { useEffect, useState } from 'react';
import { currencyAmount } from '@/lib/currency';
import { GlassBottomSheet } from './GlassBottomSheet';
import { Share2 } from 'lucide-react';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

interface ShareSheetProps {
  open: boolean;
  onClose: () => void;
  streamId?: string;
  creatorName?: string;
  title?: string;
}

export function ShareSheet({ open, onClose, streamId, creatorName, title }: ShareSheetProps) {
  const [copied, setCopied] = useState(false);
  const [referralLink, setReferralLink] = useState<string | null>(null);
  const [earns, setEarns] = useState(false);

  function directLink() {
    return streamId ? `${window.location.origin}/stream/${streamId}` : window.location.origin;
  }

  async function generateLink() {
    const token = localStorage.getItem('token');
    if (!token) {
      // For non-logged-in users, share the direct stream link
      setReferralLink(directLink());
      return;
    }

    try {
      const res = await fetch(`${API_URL}/api/viral/referral`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ streamId: streamId || undefined }),
      });
      if (!res.ok) throw new Error('No invite link');
      const data = await res.json();
      setReferralLink(data.link);
      setEarns(data.canEarn !== false);
    } catch {
      setReferralLink(directLink());
    }
  }

  function copyLink() {
    if (!referralLink) return;
    navigator.clipboard.writeText(referralLink).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  async function nativeShare() {
    const link = referralLink || directLink();
    const text = creatorName
      ? `Watch ${creatorName} live on Be With Me! ${title || ''}`
      : 'Come hang out live on Be With Me!';

    if (navigator.share) {
      try {
        await navigator.share({ title: 'Be With Me', text, url: link });
      } catch {}
    } else {
      navigator.clipboard.writeText(`${text}\n${link}`).catch(() => {});
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  }

  // Generate link on open
  useEffect(() => {
    if (!open) return;
    setReferralLink(null);
    setEarns(false);
    generateLink();
  }, [open, streamId]);

  return (
    <GlassBottomSheet open={open} onClose={() => { onClose(); setReferralLink(null); setCopied(false); }} title="Share">
      <p className="t-name text-primary">{creatorName ? `Watch @${creatorName} live` : 'Be With Me'}</p>
      {title && <p className="text-body text-secondary">{title}</p>}

      <p className="mt-4 min-h-[48px] truncate rounded-[14px] bg-ink-950 px-4 py-[13px] text-chat text-secondary">
        {referralLink || 'Getting your link'}
      </p>

      <div className="mt-3 flex gap-3">
        <button type="button" onClick={nativeShare} className="q-btn q-btn-lg q-btn-gold flex-1">
          <Share2 aria-hidden className="h-5 w-5" strokeWidth={1.9} /> Share
        </button>
        <button type="button" onClick={copyLink} disabled={!referralLink} className="q-btn q-btn-lg q-btn-quiet min-w-[124px]">
          <span aria-live="polite">{copied ? 'Copied' : 'Copy link'}</span>
        </button>
      </div>

      {/* Only when this link can actually earn. */}
      {earns && (
        <p className="mt-4 text-label font-normal text-tertiary">
          When a new friend joins from your link, you get {currencyAmount(50)}.
        </p>
      )}
    </GlassBottomSheet>
  );
}
