// Person-to-person calls: shared types, the "start a call" entry point any
// screen can use, and the ring sounds (synthesized, so there is no asset).
import { getCtx } from '@/lib/notifySound';

export type CallKind = 'video' | 'audio';

export interface CallPerson {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
}

export interface CallInfo {
  id: string;
  kind: CallKind;
  other: CallPerson;
}

const START_EVENT = 'bwm:call-start';

/** Ring someone. The call screen (mounted once in _app) takes it from here. */
export function startCall(other: CallPerson, kind: CallKind) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(START_EVENT, { detail: { other, kind } }));
}

export function onStartCall(handler: (d: { other: CallPerson; kind: CallKind }) => void) {
  const fn = (e: Event) => handler((e as CustomEvent).detail);
  window.addEventListener(START_EVENT, fn);
  return () => window.removeEventListener(START_EVENT, fn);
}

function note(c: AudioContext, freq: number, at: number, dur: number, peak: number) {
  const osc = c.createOscillator();
  const gain = c.createGain();
  osc.type = 'sine';
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(peak, at + 0.03);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  osc.connect(gain).connect(c.destination);
  osc.start(at);
  osc.stop(at + dur + 0.05);
}

/**
 * Loop a ring until the returned function is called.
 * "incoming" is a bright four-note phrase; "outgoing" is the soft double
 * tone you hear while the other phone rings.
 */
export function startRing(kind: 'incoming' | 'outgoing'): () => void {
  const c = getCtx();
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  function play() {
    if (!c || stopped) return;
    const t = c.currentTime + 0.02;
    if (kind === 'incoming') {
      [659.25, 783.99, 987.77, 783.99].forEach((f, i) => note(c, f, t + i * 0.17, 0.32, 0.16));
      [659.25, 783.99, 987.77, 1174.66].forEach((f, i) => note(c, f, t + 0.9 + i * 0.17, 0.32, 0.16));
    } else {
      note(c, 440, t, 0.42, 0.07);
      note(c, 440, t + 0.55, 0.42, 0.07);
    }
  }

  if (c) {
    const begin = () => {
      play();
      timer = setInterval(play, kind === 'incoming' ? 2600 : 3200);
    };
    if (c.state === 'running') begin();
    else c.resume().then(() => { if (!stopped && c.state === 'running') begin(); }).catch(() => {});
  }
  if (kind === 'incoming' && typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    try { navigator.vibrate([400, 250, 400, 250, 400]); } catch { /* not allowed */ }
  }

  return () => {
    stopped = true;
    if (timer) clearInterval(timer);
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try { navigator.vibrate(0); } catch { /* not allowed */ }
    }
  };
}

/** Short falling pair when a call ends. */
export function playHangup() {
  const c = getCtx();
  if (!c || c.state !== 'running') return;
  const t = c.currentTime + 0.02;
  note(c, 520, t, 0.16, 0.08);
  note(c, 390, t + 0.16, 0.24, 0.08);
}

export function clock(totalSeconds: number) {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}
