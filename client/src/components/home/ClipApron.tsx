import { ReactNode } from 'react';
import { useRouter } from 'next/router';
import { Ellipsis, MessageCircle, Share, Volume2, VolumeX } from 'lucide-react';
import { Face } from '@/components/ui/Face';
import { GlassBottomSheet } from '@/components/ui/GlassBottomSheet';
import { Row } from '@/components/ui/Row';
import { GiftButton, HeartButton } from './Hearts';
import { firstName, isHouseAccount } from '@/lib/shows';
import { haptic } from '@/utils/native';

/** Newest first, and never two in a row from one person while there is someone else to show. */
export function mixByDate<T extends { creatorId: string; username: string; at: number }>(items: T[]): T[] {
  const spread = (list: T[]) => {
    const rest = [...list].sort((a, b) => b.at - a.at);
    const out: T[] = [];
    while (rest.length) {
      const last = out[out.length - 1]?.creatorId;
      out.push(rest.splice(Math.max(0, rest.findIndex((x) => x.creatorId !== last)), 1)[0]);
    }
    return out;
  };
  return [...spread(items.filter((i) => !isHouseAccount(i.username))), ...spread(items.filter((i) => isHouseAccount(i.username)))];
}

/** A still from a clip, uncropped, so a sideways one is shown whole. For a recorded show use lib/recordingStill. */
export function muxStill(playbackId: string | null | undefined, width = 720): string | null {
  return playbackId ? `https://image.mux.com/${playbackId}/thumbnail.jpg?time=2&width=${width}` : null;
}

/** "6 min", "1 hr 12 min" */
export function lengthLabel(seconds: number): string {
  const min = Math.max(1, Math.round(seconds / 60));
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} hr${min % 60 ? ` ${min % 60} min` : ''}`;
}

/** Opens the share sheet, or copies the link where there is none. True when it was copied. */
export async function shareLink(title: string, url: string): Promise<boolean> {
  if (typeof navigator.share === 'function') {
    try { await navigator.share({ title, url }); return false; } catch (e) {
      if ((e as Error)?.name === 'AbortError') return false;
    }
  }
  try { await navigator.clipboard.writeText(url); return true; } catch { return false; }
}

export function count(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  return n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n);
}

/** One icon under the picture. The count appears only when there is something to count. */
export function ApronIcon({ label, n = 0, word, pressed, onClick, children }: {
  label: string; n?: number; /** Under the icon while there is no count, where the picture alone is not clear. */ word?: string; pressed?: boolean; onClick: () => void; children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={n > 0 ? `${label}, ${count(n)}` : label}
      aria-pressed={pressed}
      className="no-select -mx-0.5 flex h-[60px] w-11 flex-none flex-col items-center justify-center text-primary transition-opacity duration-[90ms] active:opacity-60"
    >
      {children}
      {n > 0 && <span aria-hidden className="mt-0.5 text-[13px] font-medium leading-[14px] tabular-nums text-secondary">{count(n)}</span>}
      {!n && word && <span aria-hidden className="mt-0.5 text-[13px] font-medium leading-[14px] text-secondary">{word}</span>}
    </button>
  );
}

interface ClipApronProps {
  name: string;
  username: string;
  avatarUrl?: string | null;
  /** Whose face it is, where `name` is a show's title. */
  face?: string;
  /** The screen's main button, before Share. */
  action?: ReactNode;
  /** Caption, or "Title, 6 min" for a recording. One line; tapping it opens the rest. */
  line?: string | null;
  /** Takes the caption's place for a moment. */
  notice?: ReactNode;
  following?: boolean;
  /** Leave out on your own clip. */
  onFollow?: () => void;
  liked?: boolean;
  likes?: number;
  /** Left out where there is nothing to like or comment on. */
  onLike?: () => void;
  gifts?: number;
  /** Opens the gift sheet. Leave out on your own clip: then only the count shows. */
  onGift?: () => void;
  comments?: number;
  onComment?: () => void;
  /** Left out where Share is in the More sheet instead, to leave room for the name. */
  onShare?: () => void;
  onMore: () => void;
}

/** The 67px strip under a clip: who made it, what they wrote, and what you can do. */
export function ClipApron({
  name, username, avatarUrl, face = name, action, line, notice, following, onFollow, liked, likes = 0, onLike, gifts = 0, onGift, comments = 0, onComment, onShare, onMore,
}: ClipApronProps) {
  const router = useRouter();
  const icon = { size: 24, strokeWidth: 1.9, 'aria-hidden': true } as const;
  const open = () => router.push(`/profile/${username}`);
  return (
    <div className="-mr-3 flex h-[67px] flex-none items-center">
      <button type="button" onClick={open} aria-label={`${face}'s profile`} className="mr-0.5 flex h-11 w-11 flex-none items-center active:opacity-60">
        <Face name={face} src={avatarUrl} hueKey={username} size={36} />
      </button>
      <div className="min-w-0 flex-1">
        <button type="button" onClick={open} tabIndex={-1} className="t-name relative block max-w-full !text-[16px] text-primary before:absolute before:-top-3 before:bottom-0 before:inset-x-0 before:content-[''] active:opacity-60"><span className="block truncate">{name}</span></button>
        <div className="flex items-center gap-2">
          {/* Beside the caption, not the name: a name is never cut short to make room for a button. */}
          {onFollow && !following && (
            <button
              type="button"
              onClick={() => { haptic('light'); onFollow(); }}
              aria-label={`Follow ${name}`}
              className="no-select relative flex-none text-body font-[650] text-primary before:absolute before:-inset-x-1 before:-bottom-3 before:-top-3 before:content-[''] active:opacity-60"
            >
              Follow
            </button>
          )}
          <div className="min-w-0 flex-1">
            {notice ?? (line && (
              <button type="button" onClick={onMore} className="relative block w-full text-left text-body text-secondary before:absolute before:-bottom-3 before:top-0 before:inset-x-0 before:content-[''] active:opacity-60"><span className="block truncate">{line}</span></button>
            ))}
          </div>
        </div>
      </div>
      <div className="ml-1 flex flex-none items-center">
        {onLike && (
          <HeartButton liked={!!liked} n={likes} onClick={() => { haptic('light'); onLike(); }} />
        )}
        {(onGift || gifts > 0) && <GiftButton name={firstName(face)} n={gifts} onClick={onGift} />}
        {onComment && <ApronIcon label="Comments" n={comments} onClick={onComment}><MessageCircle {...icon} /></ApronIcon>}
        {action}
        {onShare && <ApronIcon label="Share" onClick={onShare}><Share {...icon} size={23} /></ApronIcon>}
        <ApronIcon label="More" onClick={onMore}><Ellipsis {...icon} /></ApronIcon>
      </div>
    </div>
  );
}

/** Sound on or off, at the picture's bottom right. Off says what a tap does: a lone crossed-out speaker was missed. */
export function SoundButton({ on, onClick, quiet }: {
  on: boolean;
  onClick: () => void;
  /** It stands on the ground colour, beside sideways footage, not on a picture. */
  quiet?: boolean;
}) {
  const Icon = on ? Volume2 : VolumeX;
  const look = `${on ? 'q-btn-icon' : 'gap-2 !px-4'} ${quiet ? 'q-btn-quiet' : 'q-btn-video'}`;
  return (
    <button type="button" onClick={onClick} aria-label={on ? 'Turn sound off' : 'Tap for sound'} className={`q-btn ml-auto flex-none ${look}`}>
      <Icon aria-hidden size={22} strokeWidth={1.9} />
      {!on && <span>Tap for sound</span>}
    </button>
  );
}

interface MoreSheetProps {
  open: boolean;
  onClose: () => void;
  name: string;
  username: string;
  title?: string | null;
  caption?: string | null;
  hashtags?: string[];
  /** Library music that replaced the clip's own sound. */
  music?: string | null;
  onGift?: () => void;
  onShare?: () => void;
  onReport: () => void;
  children?: ReactNode;
}

/** Everything that does not fit under the picture: the whole caption, a gift, report and block. */
export function ClipMoreSheet({ open, onClose, name, username, title, caption, hashtags = [], music, onGift, onShare, onReport, children }: MoreSheetProps) {
  const router = useRouter();
  // One sheet at a time: this one leaves before the next arrives.
  const then = (f: () => void) => () => { onClose(); f(); };
  return (
    <GlassBottomSheet open={open} onClose={onClose} title={name} maxHeight="75vh">
      {title && <p className="t-name text-primary">{title}</p>}
      {caption && <p className="whitespace-pre-line break-words text-chat text-primary">{caption}</p>}
      {hashtags.length > 0 && (
        <p className="-mx-1 mt-1 flex flex-wrap">
          {hashtags.map((t) => (
            <button key={t} type="button" onClick={then(() => router.push(`/search?q=%23${encodeURIComponent(t)}`))} className="min-h-[44px] px-1 text-body text-secondary active:opacity-60">#{t}</button>
          ))}
        </p>
      )}
      {music && <p className="mt-1 text-body text-secondary">Music: {music}</p>}
      <div className={title || caption || hashtags.length || music ? 'mt-3 border-t border-hairline' : ''}>
        {children}
        {onGift && <Row title={`Send ${firstName(name)} a gift`} onClick={then(onGift)} />}
        {onShare && <Row title="Share" onClick={then(onShare)} />}
        <Row title="See profile" onClick={then(() => router.push(`/profile/${username}`))} />
        <Row title="Report or block" onClick={then(onReport)} />
      </div>
    </GlassBottomSheet>
  );
}

/** A short spoken and seen confirmation above the tab bar. */
export function Note({ children }: { children: string | null }) {
  return (
    <div role="status" className="pointer-events-none fixed inset-x-0 z-[70] flex justify-center px-4" style={{ bottom: 'calc(var(--tabbar-h) + 84px)' }}>
      {children && <span className="rounded-full bg-[rgb(var(--fg))] px-4 py-2.5 text-body font-semibold text-ground">{children}</span>}
    </div>
  );
}
