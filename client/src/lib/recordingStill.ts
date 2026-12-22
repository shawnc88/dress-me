/**
 * Pictures and previews from a recorded show. The recording starts before the
 * camera connects, so its first seconds show a grey stand-in for the person.
 *
 * The server has the same `recordingStill` (server/src/utils/recordingStill.ts);
 * tests/unit/recording-still.test.ts keeps the two alike.
 */

/** Takes a playback id or a recording's address. No `time` on purpose: Mux then picks the middle, which exists however short the show was. */
export function recordingStill(recording: string | null | undefined, size = 'width=720'): string | null {
  const id = /^(?:https:\/\/stream\.mux\.com\/)?([^./?]+)(?:\.m3u8.*)?$/.exec(recording ?? '')?.[1];
  return id ? `https://image.mux.com/${id}/thumbnail.jpg?${size}` : null;
}

/** Where a silent preview of a recording starts, in seconds. Watching the whole show still starts at 0. */
export const previewStart = (seconds: number): number => (seconds >= 60 ? 15 : 0);
