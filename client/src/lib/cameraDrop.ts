// A host's camera or connection that stops by itself. The server decides when
// the show is over (server/src/services/cameraWatch.ts); this side tells the
// host at once and tries to bring the picture back.

export type CameraWord = 'on' | 'off' | 'dropped';

/** What the server says while no picture is going out. An older one leaves `why` out. */
export interface CameraNews {
  goneForMs: number;
  endsInMs: number;
  /** Their camera stopped, or they left with it already off, or the fault is ours and they are still there. */
  why?: 'camera' | 'connection' | 'picture';
}

export interface Drop {
  /** When the picture stopped, on this phone's clock. */
  since: number;
  /** 'ours': the camera is fine, and the server can't send its picture out. */
  kind: 'camera' | 'connection' | 'elsewhere' | 'ours';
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

/** Long enough for a slow phone; after it the host may tap again. */
export const TRY_FOR_MS = 8000;

/**
 * One try at a time. A phone sometimes never answers when asked for its
 * camera: after `limit` the turn is given up, so that a new try can start. An
 * answer that comes later still counts, unless a newer try has begun.
 */
export function tries(limit = TRY_FOR_MS) {
  let turn = 0;
  let busy = false;
  let t: ReturnType<typeof setTimeout>;
  return {
    busy: () => busy,
    begin(noAnswer: () => void) {
      const mine = ++turn;
      busy = true;
      clearTimeout(t);
      t = setTimeout(() => { busy = false; noAnswer(); }, limit);
      return {
        current: () => mine === turn,
        done() { if (mine === turn) { busy = false; clearTimeout(t); } },
      };
    },
    /** Leaving: whatever is still on its way is not wanted. */
    stop() { turn++; busy = false; clearTimeout(t); },
  };
}

/** The line viewers see, in the host's first name. */
export function droppedLine(name: string, why: CameraNews['why']): string {
  if (why === 'picture') return 'The picture stopped. Hang on.';
  return why === 'connection' ? `${name} lost connection. Hang on.` : `${name}'s camera dropped. Hang on.`;
}

export function cameraTrouble(err: any, connected: boolean): string {
  if (!connected) return 'No connection yet. We keep trying.';
  if (err?.name === 'NotAllowedError') return 'Allow the camera for this app in Settings, then tap again.';
  if (err?.name === 'NotFoundError') return 'No camera found. Connect one, then tap again.';
  return 'Another app may be using your camera. Close it, then tap again.';
}

/** Say it until the server has heard. Returns a way to stop. `told`: the notice is up, said only while the host can read it. */
export function tellServer(word: CameraWord, told: boolean, send: (word: CameraWord, told: boolean) => Promise<unknown>): () => void {
  let stop = false;
  let t: ReturnType<typeof setTimeout>;
  const say = () => {
    if (stop) return;
    if (told && document.hidden) { t = setTimeout(say, 1000); return; }
    send(word, told).catch(() => { if (!stop) t = setTimeout(say, 4000); });
  };
  say();
  return () => { stop = true; clearTimeout(t); };
}

export function countdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
