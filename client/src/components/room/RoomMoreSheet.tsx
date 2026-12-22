import { useRef, useState } from 'react';
import { GlassBottomSheet } from '@/components/ui/GlassBottomSheet';
import { Row } from '@/components/ui/Row';
import { ShareSheet } from '@/components/ui/ShareSheet';
import { ReportSheet } from '@/components/ui/ReportSheet';
import { GiftLeaderboard } from '@/components/ui/GiftLeaderboard';
import { SupporterLeaderboard } from '@/components/monetization/SupporterLeaderboard';
import { firstName } from '@/lib/shows';

interface RoomMoreSheetProps {
  open: boolean;
  onClose: () => void;
  streamId: string;
  creatorId?: string;
  creatorUsername: string;
  creatorName: string;
  title: string;
  description?: string | null;
  /** Left out when there is no chat to hide. */
  chatShown?: boolean;
  onToggleChat?: () => void;
  /** The viewer's membership here: "Vip". */
  membership?: string | null;
  /** The viewer is the host: nothing to join, nobody to report. */
  own?: boolean;
  /** Names and reports need an account. */
  signedIn: boolean;
  onSignIn: () => void;
  /** Opens the creator's profile, where memberships are. */
  onProfile: () => void;
  onBlocked: () => void;
}

type Next = 'share' | 'fans' | 'report';

/** Everything in a room that is not the person, the chat or a gift. One sheet at a time. */
export function RoomMoreSheet({
  open, onClose, streamId, creatorId, creatorUsername, creatorName, title, description,
  chatShown, onToggleChat, membership, own, signedIn, onSignIn, onProfile, onBlocked,
}: RoomMoreSheetProps) {
  const [next, setNext] = useState<Next | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const first = firstName(creatorName);

  // Let this sheet leave before the next one comes up.
  const go = (n: Next) => {
    onClose();
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setNext(n), 210);
  };
  const close = () => setNext(null);

  return (
    <>
      <GlassBottomSheet open={open} onClose={onClose} title={title || `${first}'s show`} maxHeight="80vh">
        {description && <p className="pb-2 text-body text-secondary">{description}</p>}
        <Row title="Share" onClick={() => go('share')} />
        {signedIn && <Row title="Top supporters" onClick={() => go('fans')} />}
        {onToggleChat && (
          <Row title={chatShown ? 'Hide chat' : 'Show chat'} trailing={<></>} onClick={() => { onClose(); onToggleChat(); }} />
        )}
        {!own && <Row title="Membership" value={membership || undefined} onClick={() => { onClose(); onProfile(); }} />}
        {!own && <Row title={`Report or block ${first}`} danger onClick={() => { if (signedIn) go('report'); else { onClose(); onSignIn(); } }} />}
      </GlassBottomSheet>

      <ShareSheet open={next === 'share'} onClose={close} streamId={streamId} creatorName={creatorUsername} title={title} />
      <GlassBottomSheet open={next === 'fans'} onClose={close} title="Top supporters" maxHeight="80vh">
        <GiftLeaderboard streamId={streamId} />
        {creatorId && <SupporterLeaderboard creatorId={creatorId} compact />}
      </GlassBottomSheet>
      <ReportSheet
        open={next === 'report'}
        onClose={close}
        targetStreamId={streamId}
        targetCreatorId={creatorId}
        targetName={creatorUsername}
        onBlocked={onBlocked}
      />
    </>
  );
}
