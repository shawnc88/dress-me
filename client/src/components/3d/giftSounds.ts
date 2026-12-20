// Procedural gift sounds via the Web Audio API. No asset files required —
// the spike runs immediately. Real samples can be dropped in later by
// flipping the loader to load /sounds/gift-{tier}.mp3 instead of synthesizing.
//
// Why procedural for now: the existing gifting UX has zero audio. Even a
// short sine-wave chime tied to each gift is a 10× perceptual upgrade over
// silence, and it works without sourcing/licensing audio assets ahead of
// the visual upgrade landing.
//
// Three tiers map to three sonic signatures:
//   bronze : single soft chime (E5, sine, quick decay)
//   silver : root + fifth chord (A4 + E5, triangle, longer body)
//   gold   : ascending arpeggio (A4 → C#5 → E5 → A5) + low thump

let ctx: AudioContext | null = null;
let masterGain: GainNode | null = null;
let suspended = false;

function getCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (ctx) return ctx;
  const Ctor = (window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext) as typeof AudioContext | undefined;
  if (!Ctor) return null;
  try {
    ctx = new Ctor();
    masterGain = ctx.createGain();
    masterGain.gain.value = 0.35; // headroom — gifts never blow out
    masterGain.connect(ctx.destination);
    return ctx;
  } catch {
    return null;
  }
}

/** Browser autoplay policies suspend AudioContext until a user gesture.
 *  Gift triggers ARE user-gesture-driven (tap, click, socket-from-tap), so
 *  it's safe to resume on every play attempt. */
async function ensureRunning() {
  const c = getCtx();
  if (!c) return false;
  if (c.state === 'suspended' && !suspended) {
    try {
      await c.resume();
    } catch {
      suspended = true;
      return false;
    }
  }
  return c.state === 'running';
}

/** Play one short tone with an attack/release envelope. */
function playTone(
  freq: number,
  duration: number,
  opts: {
    delay?: number;
    type?: OscillatorType;
    gain?: number;
  } = {},
) {
  const c = getCtx();
  if (!c || !masterGain) return;
  const start = c.currentTime + (opts.delay ?? 0);
  const osc = c.createOscillator();
  const env = c.createGain();
  osc.type = opts.type ?? 'sine';
  osc.frequency.setValueAtTime(freq, start);
  env.gain.setValueAtTime(0, start);
  env.gain.linearRampToValueAtTime(opts.gain ?? 0.55, start + 0.012);
  env.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  osc.connect(env);
  env.connect(masterGain);
  osc.start(start);
  osc.stop(start + duration + 0.05);
}

/** Low-end thump for the gold gift — adds physical weight under the arpeggio. */
function playThump(opts: { gain?: number } = {}) {
  const c = getCtx();
  if (!c || !masterGain) return;
  const t = c.currentTime;
  const osc = c.createOscillator();
  const env = c.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(110, t);
  osc.frequency.exponentialRampToValueAtTime(50, t + 0.25);
  env.gain.setValueAtTime(0, t);
  env.gain.linearRampToValueAtTime(opts.gain ?? 0.8, t + 0.005);
  env.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
  osc.connect(env);
  env.connect(masterGain);
  osc.start(t);
  osc.stop(t + 0.35);
}

/** Single soft chime — bronze tier (small tips, low-value gifts). */
export async function playBronze() {
  if (!(await ensureRunning())) return;
  playTone(659.25, 0.5, { type: 'sine', gain: 0.45 }); // E5
}

/** Root + fifth chord — silver tier (mid-value gifts). */
export async function playSilver() {
  if (!(await ensureRunning())) return;
  playTone(440, 0.7, { type: 'triangle', gain: 0.4 }); // A4
  playTone(659.25, 0.7, { type: 'triangle', gain: 0.35, delay: 0.02 }); // E5
}

/** Ascending arpeggio + low thump — gold tier (premium gifts, screen takeover). */
export async function playGold() {
  if (!(await ensureRunning())) return;
  playThump({ gain: 0.65 });
  const notes = [440, 554.37, 659.25, 880]; // A4, C#5, E5, A5
  notes.forEach((f, i) => {
    playTone(f, 0.6, { type: 'triangle', gain: 0.5, delay: i * 0.07 });
  });
}

/** A tone that slides from one pitch to another (whistles, drops, risers). */
function playGlide(from: number, to: number, duration: number, opts: { delay?: number; type?: OscillatorType; gain?: number } = {}) {
  const c = getCtx();
  if (!c || !masterGain) return;
  const start = c.currentTime + (opts.delay ?? 0);
  const osc = c.createOscillator();
  const env = c.createGain();
  osc.type = opts.type ?? 'sine';
  osc.frequency.setValueAtTime(from, start);
  osc.frequency.exponentialRampToValueAtTime(to, start + duration);
  env.gain.setValueAtTime(0, start);
  env.gain.linearRampToValueAtTime(opts.gain ?? 0.4, start + 0.02);
  env.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  osc.connect(env);
  env.connect(masterGain);
  osc.start(start);
  osc.stop(start + duration + 0.05);
}

/** Filtered noise: whooshes (sweeping band) and crackles (short high bursts). */
function playNoise(duration: number, opts: { delay?: number; gain?: number; from?: number; to?: number; q?: number } = {}) {
  const c = getCtx();
  if (!c || !masterGain) return;
  const start = c.currentTime + (opts.delay ?? 0);
  const buf = c.createBuffer(1, Math.ceil(c.sampleRate * duration), c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  const src = c.createBufferSource();
  src.buffer = buf;
  const filter = c.createBiquadFilter();
  filter.type = 'bandpass';
  filter.Q.value = opts.q ?? 1.2;
  filter.frequency.setValueAtTime(opts.from ?? 2000, start);
  filter.frequency.exponentialRampToValueAtTime(opts.to ?? opts.from ?? 2000, start + duration);
  const env = c.createGain();
  env.gain.setValueAtTime(0, start);
  env.gain.linearRampToValueAtTime(opts.gain ?? 0.4, start + Math.min(0.04, duration / 3));
  env.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  src.connect(filter);
  filter.connect(env);
  env.connect(masterGain);
  src.start(start);
  src.stop(start + duration + 0.02);
}

// One signature per gift, so a viewer can tell what landed without looking.
const GIFT_SOUNDS: Record<string, () => void> = {
  // Heartbeat: two soft low beats, then a sweet high note.
  heart() {
    playGlide(150, 70, 0.16, { gain: 0.7 });
    playGlide(170, 80, 0.18, { gain: 0.6, delay: 0.17 });
    playTone(1318.5, 0.45, { gain: 0.22, delay: 0.3 });
  },
  // Rose: a gentle harp run upward.
  rose() {
    [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, i) => playTone(f, 0.55, { type: 'triangle', gain: 0.3, delay: i * 0.06 }));
  },
  // Star: quick twinkling bells.
  outfit() {
    [1568, 2093, 1760, 2637, 2093].forEach((f, i) => playTone(f, 0.22, { gain: 0.24, delay: i * 0.075 }));
  },
  // Spotlight: a big sweep that lands on a bright chord.
  spotlight() {
    playNoise(0.45, { from: 300, to: 5000, gain: 0.35 });
    playThump({ gain: 0.5 });
    [392, 587.33, 783.99].forEach((f) => playTone(f, 0.7, { type: 'sawtooth', gain: 0.14, delay: 0.38 }));
  },
  // Fireworks: whistle up, bang, crackle.
  fireworks() {
    playGlide(500, 2400, 0.42, { gain: 0.22 });
    playNoise(0.5, { delay: 0.42, from: 1800, to: 500, gain: 0.6, q: 0.6 });
    playGlide(120, 45, 0.35, { delay: 0.42, gain: 0.7 });
    for (let i = 0; i < 7; i++) playNoise(0.05, { delay: 0.6 + i * 0.07 + Math.random() * 0.03, from: 5000, gain: 0.22, q: 4 });
  },
  // Crown: a royal fanfare over a heavy hit, with a shimmer on top.
  crown() {
    playThump({ gain: 0.75 });
    const fanfare: Array<[number, number, number]> = [[392, 0, 0.16], [392, 0.15, 0.16], [523.25, 0.3, 0.2], [659.25, 0.48, 0.9]];
    fanfare.forEach(([f, at, len]) => {
      playTone(f, len + 0.15, { type: 'sawtooth', gain: 0.2, delay: at });
      playTone(f * 2, len + 0.15, { type: 'triangle', gain: 0.16, delay: at });
    });
    [2093, 2637, 3136].forEach((f, i) => playTone(f, 0.5, { gain: 0.12, delay: 0.55 + i * 0.07 }));
  },
  // Halo: a soft choir-like chord that swells and hangs.
  halo() {
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
      playTone(f, 1.6, { gain: 0.2, delay: i * 0.04 });
      playTone(f * 1.005, 1.6, { gain: 0.14, delay: i * 0.04 });
    });
    playTone(2093, 1.0, { gain: 0.1, delay: 0.5 });
  },
  // Diamond: glassy pings falling like light off a cut stone, over a deep hit.
  diamond() {
    playThump({ gain: 0.6 });
    [3136, 2637, 3520, 2093, 4186, 3136].forEach((f, i) => playTone(f, 0.5, { gain: 0.2, delay: 0.05 + i * 0.085 }));
    playNoise(0.6, { delay: 0.1, from: 7000, to: 9000, gain: 0.08, q: 3 });
  },
};

/** Play the sound for a specific gift; unknown gifts fall back to their tier. */
export async function playGiftSoundFor(giftId: string, tier: 'gold' | 'silver' | 'bronze') {
  const own = GIFT_SOUNDS[giftId];
  if (!own) return playGiftSound(tier);
  if (!(await ensureRunning())) return;
  own();
}

/** Dispatch by tier — used by useGiftAnimation. */
export function playGiftSound(tier: 'gold' | 'silver' | 'bronze') {
  if (tier === 'gold') return playGold();
  if (tier === 'silver') return playSilver();
  return playBronze();
}
