// A host's camera or connection that stops by itself. The server decides when
// the show is over (server/src/services/cameraWatch.ts); this side tells the
// host at once and tries to bring the picture back.

export type CameraWord = 'on' | 'off' | 'dropped';

export interface Drop {
  /** When the picture stopped, on this phone's clock. */
  since: number;
  kind: 'camera' | 'connection' | 'elsewhere';
  fixing: boolean;
  /** Why the last try did not work, in plain words. */
  note: string;
}

/** The server's limit, for the count shown before it has answered. */
export const CAMERA_LIMIT_MS = 2 * 60_000;
/** A shorter gap is a hiccup, and says nothing. */
export const DROP_AFTER_MS = 3000;
const CONNECT_AGAIN_MS = 4000;
/** On coming back, the phone often returns the camera by itself. */
const LET_IT_WAKE_MS = 1500;

/**
 * Decides when it is a drop and when to try by itself: once for a camera, then
 * again each time the host comes back to the app; every few seconds for a lost
 * connection. Only while the host is looking, because a phone gives no camera
 * to an app in the background.
 */
export function dropWatch() {
  let stopped = 0;
  let nextTry = 0;
  let elsewhere = false;
  return {
    look({ now, ok, visible }: { now: number; ok: boolean; visible: boolean }) {
      if (ok) {
        stopped = 0; nextTry = 0; elsewhere = false;
        return { since: 0, tryNow: false, elsewhere };
      }
      if (!stopped) stopped = now;
      const since = now - stopped >= DROP_AFTER_MS ? stopped : 0;
      return { since, elsewhere, tryNow: !!since && visible && !elsewhere && now >= nextTry };
    },
    trying() { nextTry = Infinity; elsewhere = false; },
    tried(now: number, connected: boolean) { if (!connected) nextTry = now + CONNECT_AGAIN_MS; },
    back(now: number) { if (stopped) nextTry = now + LET_IT_WAKE_MS; },
    /** The same host opened the show on another screen. Do not take it back unasked. */
    movedAway() { elsewhere = true; },
  };
}

export function cameraTrouble(err: any, connected: boolean): string {
  if (!connected) return 'No connection yet. We keep trying.';
  if (err?.name === 'NotAllowedError') return 'Allow the camera for this app in Settings, then tap again.';
  if (err?.name === 'NotFoundError') return 'No camera found. Connect one, then tap again.';
  return 'Another app may be using your camera. Close it, then tap again.';
}

/** Say it until the server has heard. Returns a way to stop. "Dropped" only while the host can read the notice. */
export function tellServer(word: CameraWord, send: (word: CameraWord) => Promise<unknown>): () => void {
  let stop = false;
  let t: ReturnType<typeof setTimeout>;
  const say = () => {
    if (stop) return;
    if (word === 'dropped' && document.hidden) { t = setTimeout(say, 1000); return; }
    send(word).catch(() => { if (!stop) t = setTimeout(say, 4000); });
  };
  say();
  return () => { stop = true; clearTimeout(t); };
}

export function countdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
