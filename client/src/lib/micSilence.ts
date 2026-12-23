/** 1/1000 of full scale, -60 dB: a quiet room is louder than this, an open mic never stays under it for long. */
const FLOOR = 0.001;
const WAIT_MS = 20_000;

/**
 * Tells a host nobody can hear them. `level` is null when the phone will not let
 * us measure: then we say nothing, because a wrong warning is worse than none.
 */
export function micSilence() {
  let since: number | null = null;
  return (level: number | null, now: number): boolean => {
    if (level === null || level > FLOOR) { since = null; return false; }
    since ??= now;
    return now - since >= WAIT_MS;
  };
}
