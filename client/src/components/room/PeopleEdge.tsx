import { useEffect, useRef, useState } from 'react';
import { Face } from '@/components/ui/Face';
import { firstName } from '@/lib/shows';
import type { RoomPerson } from '@/hooks/useRoomPeople';

interface PeopleEdgeProps {
  /** From useRoomPeople: signed-in people in order of arrival, never the host. */
  people: RoomPerson[];
  /** True number of people; `people` stops at 30. */
  total: number;
  /** Tap on a face. Without it the faces are not buttons. */
  onPerson?: (p: RoomPerson) => void;
  /** Host view only: one quiet Invite after the last face. */
  onInvite?: () => void;
}

/**
 * The people in the room, standing at the foot of the picture. Pass it to
 * <Stage edge={...}>. Up to 9: 52px faces cut flat by the picture's edge, with
 * first names in the apron. 10 or more: six small faces and the true number.
 */
export function PeopleEdge({ people, total, onPerson, onInvite }: PeopleEdgeProps) {
  // Someone who left stays 180 ms to walk off.
  const [shown, setShown] = useState<(RoomPerson & { going?: boolean })[]>(people);
  const seen = useRef(new Set(people.map((p) => p.id)));
  useEffect(() => {
    setShown((prev) => {
      const here = new Set(people.map((p) => p.id));
      const going = prev.filter((p) => !here.has(p.id)).map((p) => ({ ...p, going: true }));
      return [...people, ...going];
    });
    const t = setTimeout(() => {
      setShown(people);
      seen.current = new Set(people.map((p) => p.id));
    }, 200);
    return () => clearTimeout(t);
  }, [people]);

  if (total === 0 && shown.length === 0 && !onInvite) return null;

  if (total >= 10) {
    return (
      <div className="flex h-[45px] items-end px-4">
        <div className="flex h-9 items-center overflow-hidden rounded-full bg-[rgb(7_6_14/.58)] pr-3.5 text-[#fff]">
          {people.slice(0, 6).map((p, i) => (
            <Face hueKey={p.username} key={p.id} name={p.displayName} src={p.avatarUrl} size={36} className={i ? '-ml-2.5' : ''} />
          ))}
          <span className="ml-2.5 text-[15px] font-semibold tabular-nums">{total.toLocaleString()} people here</span>
        </div>
      </div>
    );
  }

  return (
    <ul className="scrollbar-hide flex gap-3 overflow-x-auto px-4">
      {shown.map((p) => {
        const name = p.isMe ? 'You' : firstName(p.displayName);
        const face = (
          <>
            <span className="flex h-[45px] w-[52px] items-start overflow-hidden">
              <span className={p.going ? 'face-fall block' : seen.current.has(p.id) ? 'block' : 'face-rise block'}>
                <Face hueKey={p.username} name={p.displayName} src={p.avatarUrl} size={52} />
              </span>
            </span>
            <span className="mt-1.5 block w-full truncate text-center text-label font-medium text-secondary">{name}</span>
          </>
        );
        return (
          <li key={p.id} className="w-[52px] flex-none">
            {onPerson && !p.isMe ? (
              <button type="button" onClick={() => onPerson(p)} aria-label={p.displayName} className="block w-full active:opacity-60">{face}</button>
            ) : face}
          </li>
        );
      })}
      {onInvite && (
        <li className="w-[52px] flex-none">
          <button type="button" onClick={onInvite} className="block w-full active:opacity-60">
            <span className="flex h-[45px] w-[52px] items-start overflow-hidden">
              <span aria-hidden className="flex h-[52px] w-[52px] flex-none items-center justify-center rounded-full bg-ink-800 text-[24px] font-light leading-none">+</span>
            </span>
            <span className="mt-1.5 block text-center text-label font-medium text-secondary">Invite</span>
          </button>
        </li>
      )}
    </ul>
  );
}
