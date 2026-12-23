/** Seconds into the recording. The camera is on by then. */
const STILL_AT = 5;

/**
 * A still from a recorded show. The recording starts before the camera
 * connects, so its first seconds show a grey stand-in for the person.
 *
 * Takes a playback id or a recording's address. Taken a few seconds in: the
 * middle is often blank, because a phone that drops out leaves the show running
 * without it. Past the end of a very short show, Mux gives the last frame.
 *
 * The app has the same function (client/src/lib/recordingStill.ts);
 * tests/unit/recording-still.test.ts keeps the two alike.
 */
export function recordingStill(recording: string | null | undefined, size = 'width=720'): string | null {
  const id = /^(?:https:\/\/stream\.mux\.com\/)?([^./?]+)(?:\.m3u8.*)?$/.exec(recording ?? '')?.[1];
  return id ? `https://image.mux.com/${id}/thumbnail.jpg?${size}&time=${STILL_AT}` : null;
}
