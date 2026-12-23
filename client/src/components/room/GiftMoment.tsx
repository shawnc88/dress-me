import { useEffect, useRef } from 'react';
import { AWAY, GiftShow, type ShowHandle } from '@/components/spectacle/GiftShow';
import { thumbUrl } from '@/components/live-effects/glb/manifest';
import { GIFTS } from '@/lib/liveEffects/catalog';
import { firstName } from '@/lib/shows';
import type { ShowGift } from '@/lib/spectacle/director';
import { BIG } from '@/lib/spectacle/looks';
import { getStoredUser } from '@/utils/authUser';
import { connectSocket, getSocket } from '@/utils/socket';

/** Total value that earns the big moment. Ten Stars count the same as one Crown. */
export const BIG_GIFT = BIG;

/** Height of the pinned row at the foot of the room: composer, or Send. Nothing here covers it. */
export const ROOM_FOOT = 'calc(60px + max(12px, env(safe-area-inset-bottom, 0px)))';
export const ROOM_FOOT_KEYBOARD = '68px';

interface GiftMomentProps {
  streamId: string;
  hostName?: string;
  /** This is the host's own screen. */
  isHost?: boolean;
  /** Names and the room sentence stand under the picture, so the banner may lie over them. */
  strip?: boolean;
  /** Where the giver stands, px from the left of the room: the gift flies in from there. */
  originFor?: (username: string) => number;
  /** Small room for words: the keyboard is up. */
  compact?: boolean;
  /** Told while a gift worth 300 or more is showing, so nothing else sits where it lands. */
  onActive?: (active: boolean) => void;
}

/**
 * Every gift the server says was paid for, celebrated on this screen: the same moment for the sender, the host and
 * everyone watching. Put it inside <Stage top={...}>: below that slot's own buttons, above the picture.
 */
export function GiftMoment({ streamId, hostName = '', isHost = false, strip = false, originFor, compact = false, onActive }: GiftMomentProps) {
  const show = useRef<ShowHandle>(null);
  useEffect(() => {
    const token = localStorage.getItem('token');
    if (!streamId || !token) return;
    const socket = getSocket() ?? connectSocket(token);
    let missed: { at: number; g: ShowGift }[] = [];
    const onGift = (d: any) => {
      if (!d?.giftType || (d.streamId && d.streamId !== streamId)) return;
      const count = Math.max(1, Number(d.quantity) || 1), giver = d.pool ? d.pool.clubName || 'The club' : firstName(d.sender || 'Someone');
      const names = d.pool ? (d.pool.contributors ?? []).map((c: any) => firstName(c?.displayName || c?.username || '')).filter(Boolean) : undefined;
      const me = getStoredUser() as { username?: string } | null;
      const g: ShowGift = {
        id: String(d.id ?? `${Date.now()}${Math.random()}`), type: d.giftType, count, total: Number(d.threads) || 0, giver, names,
        who: d.pool ? `club ${giver}` : d.senderUsername || giver, avatar: d.pool ? null : d.senderAvatar, you: !d.pool && !!me?.username && me.username === d.senderUsername,
      };
      if (!document.hidden) show.current?.push(g);
      else if (g.total >= BIG) missed = [...missed.slice(-49), { at: Date.now(), g }];
    };
    // Back in the app: the big ones of the last minute still play. The chat has the rest.
    const back = () => { if (document.hidden) return; const m = missed; missed = []; m.filter((x) => Date.now() - x.at < AWAY).forEach((x) => show.current?.push(x.g)); };
    socket.on('gift-received', onGift);
    document.addEventListener('visibilitychange', back);
    return () => { socket.off('gift-received', onGift); document.removeEventListener('visibilitychange', back); };
  }, [streamId]);

  // The art has to be there the instant a gift lands, so fetch it once the room has settled.
  useEffect(() => {
    const t = setTimeout(() => GIFTS.forEach((g) => { const src = thumbUrl(g.id); if (src) new Image().src = src; }), 1500);
    return () => clearTimeout(t);
  }, []);

  return (
    // This slot starts 7px under the notch; the show starts at the picture's top left, below the buttons beside it.
    <div className="pointer-events-none absolute -inset-x-4" style={{ top: 'calc(-7px - env(safe-area-inset-top, 0px))', height: 'calc(var(--stage-h) + 72px)', zIndex: -1 }}>
      <GiftShow ref={show} host={isHost ? 'you' : firstName(hostName) || 'them'} strip={strip && !compact} faces={strip} originFor={originFor} onActive={onActive} />
    </div>
  );
}
