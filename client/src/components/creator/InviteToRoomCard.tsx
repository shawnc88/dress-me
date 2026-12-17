import { useState } from 'react';
import { motion } from 'framer-motion';
import { Share2, Check, Link2 } from 'lucide-react';
import { useViewerJoins } from '@/hooks/useViewerJoins';

interface Props {
  streamId: string;
  title?: string;
  /** 'live' while broadcasting, 'preview' on the camera check before going live. */
  mode?: 'live' | 'preview';
}

/**
 * The creator's way to fill their own room. A new creator has no followers,
 * so the go-live push reaches nobody; the link is the only thing that brings
 * people in. Shown large until the first viewer joins, then stays as one row.
 */
export function InviteToRoomCard({ streamId, title, mode = 'live' }: Props) {
  const [copied, setCopied] = useState(false);
  const { recentJoins } = useViewerJoins(streamId);

  if (!streamId) return null;

  const link = typeof window !== 'undefined' ? `${window.location.origin}/stream/${streamId}` : '';
  const text = title ? `I'm live on Be With Me: ${title}` : "I'm live on Be With Me. Come hang out.";
  const empty = recentJoins.length === 0;

  function flashCopied() {
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      flashCopied();
    } catch {
      /* clipboard blocked: the share button still works */
    }
  }

  async function share() {
    if (navigator.share) {
      try {
        await navigator.share({ title: 'Be With Me', text, url: link });
      } catch {
        /* sheet dismissed */
      }
      return;
    }
    await copy();
  }

  const heading =
    mode === 'preview'
      ? 'Send your link before you go live'
      : empty
        ? "You're live. Rooms fill from your link."
        : 'Bring more people in';
  const body =
    mode === 'preview'
      ? 'Text it to three people and post it to your story. They land in your room the second you start.'
      : empty
        ? 'New rooms start quiet. Post this link to your story or text it to a few friends, and stay on for ten minutes. We just told the Be With Me team you are live.'
        : null;

  return (
    <div className="rounded-2xl border border-gold-400/30 bg-gold-400/[0.06] p-4">
      <p className="text-sm font-semibold text-white">{heading}</p>
      {body && <p className="mt-1 text-xs leading-relaxed text-secondary">{body}</p>}
      <div className="mt-3 flex gap-2">
        <motion.button
          type="button"
          whileTap={{ scale: 0.97 }}
          onClick={share}
          className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-gold-400 px-4 py-3 text-sm font-bold text-black"
        >
          <Share2 className="h-4 w-4" />
          Share my live
        </motion.button>
        <motion.button
          type="button"
          whileTap={{ scale: 0.97 }}
          onClick={copy}
          aria-label="Copy link"
          className="flex items-center justify-center gap-2 rounded-xl border border-gold-400/40 px-4 py-3 text-sm font-semibold text-gold-400"
        >
          {copied ? <Check className="h-4 w-4" /> : <Link2 className="h-4 w-4" />}
          {copied ? 'Copied' : 'Copy link'}
        </motion.button>
      </div>
    </div>
  );
}
