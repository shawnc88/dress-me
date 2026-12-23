import { useRouter } from 'next/router';
import { X } from 'lucide-react';
import { Face } from '@/components/ui/Face';
import { useReminder } from '@/hooks/useReminder';
import { personHue } from '@/lib/hue';
import { firstName, formatShow, showState, type Show } from '@/lib/shows';
import { getStoredUser } from '@/utils/authUser';

/** The next booked show, at the foot of one clip per visit. */
export function NextShowStrip({ show, onClose }: { show: Show; onClose: () => void }) {
  const router = useRouter();
  const { mine, busy, error, toggle } = useReminder(show.id);
  if (!show.scheduledFor) return null;
  const when = formatShow(show.scheduledFor);
  const state = showState(show);
  const first = firstName(show.creator.displayName);
  const day = when.distance === 'today' ? 'Today' : new Date(show.scheduledFor).toLocaleDateString(undefined, { weekday: 'short' });
  const own = getStoredUser()?.id === show.creator.userId;
  return (
    <section aria-label="Next show" data-hue={personHue(show.creator.username)} className="on-deep rounded-2xl pl-3">
      <div className="flex min-h-[64px] items-center">
        <button
          type="button"
          onClick={() => router.push(`/class/${show.id}`)}
          aria-label={`${show.creator.displayName}, ${when.spokenDay} at ${when.time}`}
          className="flex min-w-0 flex-1 items-center gap-3 self-stretch text-left active:opacity-60"
        >
          <Face hueKey={show.creator.username} name={show.creator.displayName} src={show.creator.avatarUrl} />
          <span className="min-w-0">
            <span className="t-h2 block truncate text-primary">{state === 'starting' ? 'Any minute' : `${day} ${when.time}`}</span>
            <span className="block truncate text-body text-secondary">{first}{state === 'soon' ? ', within the hour' : `, ${when.distance}`}</span>
          </span>
        </button>
        {!own && (
          <button type="button" onClick={toggle} aria-pressed={mine} aria-busy={busy || undefined} className="q-btn q-btn-sm q-btn-quiet ml-2 flex-none !px-3">
            {mine ? 'Reminder set' : 'Remind me'}
          </button>
        )}
        <button type="button" onClick={onClose} aria-label="Close" className="top-action flex-none !text-secondary">
          <X aria-hidden size={20} strokeWidth={1.9} />
        </button>
      </div>
      {error && <p role="alert" className="pb-3 pr-3 text-body text-secondary">{error}</p>}
    </section>
  );
}
