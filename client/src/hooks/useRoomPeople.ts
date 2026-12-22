import { useEffect, useState } from 'react';
import { apiFetch } from '@/utils/api';
import { getStoredUser } from '@/utils/authUser';
import { connectSocket } from '@/utils/socket';

export interface RoomPerson {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  /** The viewer themselves: drawn as "You", left out of the sentence. */
  isMe: boolean;
}

export interface RoomPeople {
  /** Signed-in people in order of arrival, never the host. Empty for a signed-out visitor. */
  people: RoomPerson[];
  /** True number of signed-in people (can be more than `people`, which stops at 30). */
  total: number;
  guests: number;
  /** False until the first answer: draw nothing rather than a zero. */
  ready: boolean;
}

const EMPTY: RoomPeople = { people: [], total: 0, guests: 0, ready: false };

/**
 * Who is in a room. Reads once, follows arrivals and departures as they happen,
 * and re-reads every 20 s and after a dropped connection. Pass null to pause.
 */
export function useRoomPeople(streamId: string | null | undefined, hostUserId?: string): RoomPeople {
  const [room, setRoom] = useState<RoomPeople>(EMPTY);

  useEffect(() => {
    setRoom(EMPTY);
    if (!streamId) return;
    let live = true;
    const me = getStoredUser()?.id;
    const tag = (p: Omit<RoomPerson, 'isMe'>): RoomPerson => ({ ...p, isMe: p.id === me });

    const read = () =>
      apiFetch<{ people: Omit<RoomPerson, 'isMe'>[]; total: number; guests: number }>(`/api/engagement/${streamId}/people`)
        .then((d) => { if (live) setRoom({ people: d.people.map(tag), total: d.total, guests: d.guests, ready: true }); })
        .catch(() => {}); // keep the last true answer
    read();
    const timer = setInterval(() => { if (!document.hidden) read(); }, 20_000);

    const token = localStorage.getItem('token');
    const socket = token ? connectSocket(token) : null;
    const onJoin = (e: any) => {
      if (e?.streamId !== streamId) return;
      if (e.isGuest || !e.user?.id) { setRoom((r) => ({ ...r, guests: r.guests + 1 })); return; }
      if (e.user.id === hostUserId) return;
      const { id, username, displayName, avatarUrl } = e.user;
      setRoom((r) =>
        r.people.some((p) => p.id === id)
          ? r
          : { ...r, people: [...r.people, tag({ id, username, displayName, avatarUrl })], total: r.total + 1 });
    };
    const onLeave = (e: any) => {
      if (e?.streamId !== streamId) return;
      setRoom((r) =>
        r.people.some((p) => p.id === e.userId)
          ? { ...r, people: r.people.filter((p) => p.id !== e.userId), total: Math.max(0, r.total - 1) }
          : r);
    };
    socket?.on('viewer:joined', onJoin);
    socket?.on('viewer:left', onLeave);
    socket?.on('connect', read);
    return () => {
      live = false;
      clearInterval(timer);
      socket?.off('viewer:joined', onJoin);
      socket?.off('viewer:left', onLeave);
      socket?.off('connect', read);
    };
  }, [streamId, hostUserId]);

  return room;
}
