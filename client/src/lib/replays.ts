import { recordingStill } from './recordingStill';

/**
 * Replay rows — the one place the server's stream/replay shapes become tiles.
 *
 * `GET /api/replays?following=1` may answer with rows that are streams, rows
 * that wrap a stream, or a `preview` array on a 403. All three land here so the
 * shelf and the player agree about what a replay is.
 */
export interface ReplayRow {
  id: string;
  title: string;
  endedAt: string | null;
  creatorName: string | null;
  creatorUsername: string | null;
  creatorAvatarUrl: string | null;
  thumbnailUrl: string | null;
  muxPlaybackId: string | null;
  /** The server marks the ones this member already opened. */
  watched?: boolean;
}

export function normalizeReplay(raw: unknown): ReplayRow | null {
  const r = raw as Record<string, any> | null;
  if (!r || !(r.id || r.streamId)) return null;
  const stream = (r.stream ?? r) as Record<string, any>;
  const creator = (r.creator ?? stream.creator ?? {}) as Record<string, any>;
  const user = (creator.user ?? creator) as Record<string, any>;
  return {
    id: String(r.id ?? r.streamId),
    watched: !!r.watched,
    title: String(stream.title || r.title || 'Live show'),
    endedAt: stream.endedAt ?? r.endedAt ?? stream.updatedAt ?? null,
    creatorName: user.displayName ?? user.username ?? null,
    creatorUsername: user.username ?? null,
    creatorAvatarUrl: user.avatarUrl ?? null,
    thumbnailUrl: stream.thumbnailUrl ?? r.thumbnailUrl ?? null,
    muxPlaybackId: stream.muxPlaybackId ?? r.muxPlaybackId ?? null,
  };
}

export function replayRowsFrom(body: unknown): ReplayRow[] {
  const b = body as Record<string, any> | null;
  const list = Array.isArray(b)
    ? b
    : Array.isArray(b?.replays)
      ? (b!.replays as unknown[])
      : Array.isArray(b?.items)
        ? (b!.items as unknown[])
        : Array.isArray(b?.preview)
          ? (b!.preview as unknown[])
          : [];
  return list.map(normalizeReplay).filter((r): r is ReplayRow => !!r);
}

/** A still from the show itself — Mux renders one per playback id. */
export function replayThumb(row: ReplayRow): string | null {
  if (row.muxPlaybackId) {
    return recordingStill(row.muxPlaybackId, 'width=480&height=854&fit_mode=crop');
  }
  return row.thumbnailUrl;
}

/** "Tonight" · "Yesterday" · "Saturday" · "Nov 2" — the night it happened. */
export function endedLabel(iso: string | null): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const days = Math.floor((Date.now() - t) / 86_400_000);
  if (days <= 0) return 'Tonight';
  if (days === 1) return 'Yesterday';
  if (days < 7) return new Date(t).toLocaleDateString('en-US', { weekday: 'long' });
  return new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
