// Small interface sounds (taps, tab swooshes, toggles), synthesized with Web
// Audio so there are no files to load. One delegated listener covers every
// button and link in the app; an element can pick its own sound with
// data-sound="tick|swoosh|pop|none". Quiet by design, and silent when the
// phone's ring switch is off (iOS mutes Web Audio there).
import { getCtx } from './notifySound';

export type UiSound = 'tick' | 'swoosh' | 'pop';
const MUTE_KEY = 'bwm:uiSound';

export function uiSoundMuted(): boolean {
  try { return localStorage.getItem(MUTE_KEY) === 'off'; } catch { return false; }
}
export function setUiSoundMuted(muted: boolean) {
  try { muted ? localStorage.setItem(MUTE_KEY, 'off') : localStorage.removeItem(MUTE_KEY); } catch { /* private mode */ }
}

function noise(c: AudioContext, dur: number): AudioBufferSourceNode {
  const buf = c.createBuffer(1, Math.ceil(c.sampleRate * dur), c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const src = c.createBufferSource();
  src.buffer = buf;
  return src;
}

function tick(c: AudioContext) {
  const t = c.currentTime;
  const o = c.createOscillator(); const g = c.createGain();
  o.type = 'sine';
  o.frequency.setValueAtTime(1500, t);
  o.frequency.exponentialRampToValueAtTime(700, t + 0.045);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.07, t + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);
  o.connect(g).connect(c.destination); o.start(t); o.stop(t + 0.07);
}

function swoosh(c: AudioContext) {
  const t = c.currentTime;
  const n = noise(c, 0.2); const f = c.createBiquadFilter(); const g = c.createGain();
  f.type = 'bandpass'; f.Q.value = 1.4;
  f.frequency.setValueAtTime(500, t);
  f.frequency.exponentialRampToValueAtTime(3800, t + 0.16);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.075, t + 0.05);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.19);
  n.connect(f).connect(g).connect(c.destination); n.start(t); n.stop(t + 0.2);
}

function pop(c: AudioContext) {
  const t = c.currentTime;
  const o = c.createOscillator(); const g = c.createGain();
  o.type = 'sine';
  o.frequency.setValueAtTime(420, t);
  o.frequency.exponentialRampToValueAtTime(1050, t + 0.07);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.11, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
  o.connect(g).connect(c.destination); o.start(t); o.stop(t + 0.14);
}

const PLAYERS: Record<UiSound, (c: AudioContext) => void> = { tick, swoosh, pop };

export function playUi(kind: UiSound) {
  if (uiSoundMuted()) return;
  const c = getCtx();
  if (!c) return;
  const go = () => { try { PLAYERS[kind](c); } catch { /* audio unavailable */ } };
  if (c.state === 'running') go();
  else c.resume().then(() => { if (c.state === 'running') go(); }).catch(() => {});
}

/** Which sound fits the thing that was tapped. */
function soundFor(el: Element): UiSound | null {
  const own = el.closest('[data-sound]')?.getAttribute('data-sound');
  if (own === 'none') return null;
  if (own === 'tick' || own === 'swoosh' || own === 'pop') return own;
  if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') return null;
  // Moving to another screen or tab swooshes; switches and likes pop; the rest tick.
  if (el.closest('nav') || el.getAttribute('role') === 'tab') return 'swoosh';
  if (el.tagName === 'A') return 'swoosh';
  if (el.getAttribute('role') === 'switch' || el.hasAttribute('aria-pressed')) return 'pop';
  return 'tick';
}

let wired = false;
/** Call once at app start. */
export function armUiSound() {
  if (wired || typeof document === 'undefined') return;
  wired = true;
  document.addEventListener('click', (e) => {
    const target = e.target as Element | null;
    const el = target?.closest?.('button, a[href], [role="button"], [role="tab"], [role="switch"]');
    if (!el) return;
    const kind = soundFor(el);
    if (kind) playUi(kind);
  }, { capture: true, passive: true });
}
