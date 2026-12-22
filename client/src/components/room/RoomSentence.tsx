import { useEffect, useRef, useState } from 'react';
import { FitText } from '@/components/ui/FitText';
import { firstName } from '@/lib/shows';
import type { RoomPeople } from '@/hooks/useRoomPeople';

interface RoomSentenceProps {
  room: RoomPeople;
  hostName: string;
  /**
   * viewer: in the room. visitor: in the room, signed out (they are one of the
   * guests, and get no names). preview: looking in from outside. host: on camera.
   */
  as?: 'viewer' | 'visitor' | 'preview' | 'host';
  className?: string;
}

const list = (parts: string[]) =>
  parts.length < 2 ? parts[0] ?? '' : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
const others = (n: number) => (n === 1 ? '1 other' : `${n} others`);

/** "Dee, Marcus and 2 others are in here with Shawn." Null when there is nothing true to say. */
export function roomSentence(room: RoomPeople, hostName: string, as: NonNullable<RoomSentenceProps['as']> = 'viewer', most = 2): string | null {
  if (!room.ready) return null;
  const host = as === 'host' ? 'you' : firstName(hostName);
  const guests = Math.max(0, room.guests - (as === 'visitor' ? 1 : 0));

  if (as === 'visitor' || (room.people.length === 0 && room.total > 0)) {
    // Signed out: a number, because names are for people who are signed in.
    const n = room.total + guests;
    if (n > 0) return `${n === 1 ? '1 person is' : `${n} people are`} in here with ${host}.`;
    return as === 'visitor' ? `You're here with ${host}.` : null;
  }

  const inRoom = as === 'viewer';
  const names = room.people.filter((p) => !p.isMe || !inRoom).map((p) => firstName(p.displayName));
  const count = room.total - (inRoom && room.people.some((p) => p.isMe) ? 1 : 0);
  const guestWords = guests === 1 ? 'a guest' : guests > 1 ? `${guests} guests` : null;

  if (count <= 0) {
    if (inRoom) return guestWords ? `You and ${guestWords} are here with ${host}.` : `You're here with ${host}.`;
    if (!guestWords) return null;
    return `${guestWords[0].toUpperCase()}${guestWords.slice(1)} ${guests === 1 ? 'is' : 'are'} in here with ${host}.`;
  }
  const said = names.slice(0, Math.min(count, most));
  const parts = count > said.length ? [...said, others(count - said.length)] : said;
  if (guestWords) parts.push(guestWords);
  return `${list(parts)} ${parts.length === 1 ? 'is' : 'are'} in here with ${host}.`;
}

/**
 * The same, short enough for one line: without the host's name first, then with
 * one name instead of two.
 */
function oneLine(room: RoomPeople, hostName: string, as: NonNullable<RoomSentenceProps['as']>): string | null {
  const full = roomSentence(room, hostName, as);
  if (!full || full.length <= 44) return full;
  const bare = (t: string) => t.replace(/ with [^,]+\.$/, '.');
  return bare(full).length <= 46 ? bare(full) : bare(roomSentence(room, hostName, as, 1) ?? full);
}

/** The room in one sentence. Read aloud when it changes, at most every 5 seconds. */
export function RoomSentence({ room, hostName, as = 'viewer', className = '' }: RoomSentenceProps) {
  const text = roomSentence(room, hostName, as);
  const [spoken, setSpoken] = useState('');
  const last = useRef(0);
  useEffect(() => {
    const t = setTimeout(() => { last.current = Date.now(); setSpoken(text ?? ''); }, Math.max(0, last.current + 5000 - Date.now()));
    return () => clearTimeout(t);
  }, [text]);

  return (
    <>
      {text && (
        <p aria-hidden className={`overflow-hidden text-primary ${className}`}>
          {/* One line, so the chat keeps its room. */}
          <FitText max={22} min={17}><span className="t-h2 !text-[1em]">{oneLine(room, hostName, as)}</span></FitText>
        </p>
      )}
      <p className="sr-only" aria-live="polite">{spoken}</p>
    </>
  );
}
