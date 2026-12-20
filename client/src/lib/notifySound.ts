// Message chime, synthesized with Web Audio so there is no asset to load.
// Browsers keep audio suspended until the user has touched the page, so the
// context is created and resumed on the first tap or key press.

let ctx: AudioContext | null = null;

export function getCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (ctx) return ctx;
  const Ctor = (window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext) as
    | typeof AudioContext
    | undefined;
  if (!Ctor) return null;
  try {
    ctx = new Ctor();
  } catch {
    ctx = null;
  }
  return ctx;
}

let armed = false;
/** Call once at app start: unlocks audio on the first user gesture. */
export function armNotifySound() {
  if (armed || typeof window === 'undefined') return;
  armed = true;
  const unlock = () => {
    const c = getCtx();
    if (c && c.state === 'suspended') c.resume().catch(() => {});
  };
  window.addEventListener('pointerdown', unlock, { passive: true });
  window.addEventListener('keydown', unlock, { passive: true });
}

/** Two soft rising notes. Silent if audio is still locked or unsupported. */
export function playMessageChime() {
  const c = getCtx();
  if (!c) return;
  if (c.state !== 'running') {
    // Still starting up after the unlocking tap (or re-suspended in a
    // background tab): play as soon as it is running; stays silent if the
    // browser refuses because nobody has touched the page yet.
    c.resume().then(() => { if (c.state === 'running') ring(c); }).catch(() => {});
    return;
  }
  ring(c);
}

function ring(c: AudioContext) {
  const now = c.currentTime;
  [
    { freq: 880, at: 0 },
    { freq: 1318.5, at: 0.11 },
  ].forEach(({ freq, at }) => {
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, now + at);
    gain.gain.exponentialRampToValueAtTime(0.18, now + at + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + at + 0.32);
    osc.connect(gain).connect(c.destination);
    osc.start(now + at);
    osc.stop(now + at + 0.34);
  });
}
