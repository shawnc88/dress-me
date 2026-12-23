/**
 * Pictures and previews from a recorded show. The recording starts before the
 * camera connects, so its first seconds show a grey stand-in for the person.
 *
 * The server has the same `recordingStill` (server/src/utils/recordingStill.ts);
 * tests/unit/recording-still.test.ts keeps the two alike.
 */

/** Seconds into the recording. The camera is on by then. */
const STILL_AT = 5;

/** Takes a playback id or a recording's address. Taken a few seconds in: the middle is often blank, because a phone that drops out leaves the show running without it. Past the end of a very short show, Mux gives the last frame. */
export function recordingStill(recording: string | null | undefined, size = 'width=720'): string | null {
  const id = /^(?:https:\/\/stream\.mux\.com\/)?([^./?]+)(?:\.m3u8.*)?$/.exec(recording ?? '')?.[1];
  return id ? `https://image.mux.com/${id}/thumbnail.jpg?${size}&time=${STILL_AT}` : null;
}

/** Where a silent preview of a recording starts, in seconds. Watching the whole show still starts at 0. */
export const previewStart = (seconds: number): number => (seconds >= 60 ? 15 : 0);

/** A looping preview comes round to 0, the grey part, so each round moves on to its start. For `onTimeUpdate`. */
export const skipOpening = (start: number) => (e: any) => {
  const v = e?.currentTarget ?? e?.target;
  // A recording shorter than the show said may not reach the start: then leave it alone.
  if (start > 0 && v?.currentTime < start - 1 && v.duration > start + 5) v.currentTime = start;
};
