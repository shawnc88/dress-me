import { useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { GlassBottomSheet } from '@/components/ui/GlassBottomSheet';
import { getSocket } from '@/utils/socket';
import { haptic } from '@/utils/native';

interface PollOption {
  id: string;
  text: string;
  votes: number;
}

interface Poll {
  id: string;
  question: string;
  options: PollOption[];
  isActive: boolean;
}

/** The host's question as one line above the chat. The answers open in a sheet. */
export function PollOverlay({ poll, streamId }: { poll: Poll; streamId: string }) {
  const [open, setOpen] = useState(false);
  const [voted, setVoted] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [options, setOptions] = useState(poll.options);
  useEffect(() => { setOptions(poll.options); setVoted(null); setOpen(false); }, [poll.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Every vote comes back to the whole room, our own included: count it there, once.
  useEffect(() => {
    const socket = getSocket();
    const onVote = (d: any) => {
      if (d?.pollId !== poll.id) return;
      setOptions((prev) => prev.map((o) => (o.id === d.optionId ? { ...o, votes: (o.votes || 0) + 1 } : o)));
    };
    socket?.on('poll-updated', onVote);
    return () => { socket?.off('poll-updated', onVote); };
  }, [poll.id]);

  const total = options.reduce((sum, o) => sum + (o.votes || 0), 0);
  const vote = (optionId: string) => {
    if (voted) return;
    const socket = getSocket();
    if (!socket?.connected) { setFailed(true); return; }
    haptic('light');
    socket.emit('poll-vote', { streamId, pollId: poll.id, optionId });
    setFailed(false);
    setVoted(optionId);
  };

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="flex min-h-[44px] w-full items-center gap-3 text-left active:opacity-60">
        <span className="min-w-0 flex-1 truncate text-chat font-[650] text-primary">{poll.question}</span>
        <span className="flex-none text-body text-secondary">{voted ? 'See answers' : 'Vote'}</span>
      </button>
      <GlassBottomSheet open={open} onClose={() => setOpen(false)} title={poll.question}>
        {options.map((o) => {
          const pct = total > 0 ? Math.round(((o.votes || 0) / total) * 100) : 0;
          return (
            <button
              key={o.id}
              type="button"
              onClick={() => vote(o.id)}
              disabled={!!voted}
              aria-pressed={voted === o.id}
              className="flex min-h-[56px] w-full items-center gap-3 border-t border-hairline text-left first:border-t-0"
            >
              <span className="t-name min-w-0 flex-1">{o.text}</span>
              {voted === o.id && <Check aria-label="Your vote" className="h-5 w-5 flex-none text-gold-400" strokeWidth={2.4} />}
              {voted && total > 0 && <span className="w-12 flex-none text-right text-body tabular-nums text-secondary">{pct}%</span>}
            </button>
          );
        })}
        {failed && <p role="alert" className="pt-3 text-body text-live">Your vote didn&apos;t send. Try again.</p>}
      </GlassBottomSheet>
    </>
  );
}
