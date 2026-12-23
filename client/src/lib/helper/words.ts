/**
 * What someone said, made even: one lower-case line to match against, and the
 * way back to the words as they were written, so a title is never rewritten.
 * Speech-to-text slips ("life" for "live", "ate" for "8") are put right here
 * and only in the matching line.
 */

export interface Heard {
  raw: string;
  norm: string;
  /** Each word: where it is in `norm` and where it is in `raw`. */
  words: { n: [number, number]; r: [number, number] }[];
}

export const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
export const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

const NUMBERS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth', 'thirteenth',
  'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth', 'twentieth'];

const SAME: Record<string, string> = {
  weak: 'week', fortnight: '2 weeks', cashout: 'cash out', couple: '2', life: 'live', lives: 'live', alive: 'a live', livestream: 'live', livestreams: 'live', lifestream: 'live', broadcast: 'live',
  skedule: 'schedule', shedule: 'schedule', schedual: 'schedule', scheduel: 'schedule', scheduling: 'schedule', scheduled: 'schedule', schedules: 'schedule', sched: 'schedule',
  tonite: 'tonight', '2nite': 'tonight', tonights: 'tonight', "tonight's": 'tonight', "today's": 'today', todays: 'today',
  tmrw: 'tomorrow', tmr: 'tomorrow', tmw: 'tomorrow', tomo: 'tomorrow', tomoz: 'tomorrow', '2morrow': 'tomorrow', tommorow: 'tomorrow', tommorrow: 'tomorrow', tomorrows: 'tomorrow', "tomorrow's": 'tomorrow',
  tue: 'tuesday', tues: 'tuesday', weds: 'wednesday', wensday: 'wednesday', wendsday: 'wednesday', thu: 'thursday', thur: 'thursday', thurs: 'thursday', fri: 'friday',
  jan: 'january', feb: 'february', apr: 'april', jun: 'june', jul: 'july', aug: 'august', sep: 'september', sept: 'september', oct: 'october', nov: 'november', dec: 'december',
  "o'clock": 'oclock', oclock: 'oclock', midday: 'noon', noontime: 'noon', til: 'to', till: 'to', until: 'to',
  mins: 'minutes', min: 'minutes', minute: 'minutes', hrs: 'hours', hr: 'hours', hour: 'hours', evening: 'evening', evenings: 'evening', nite: 'night',
  bucks: 'dollars', buck: 'dollars', dollar: 'dollars', usd: 'dollars', '£': 'pounds', '€': 'euros', '&': 'and', '@': 'at',
  gonna: 'going to', wanna: 'want to', lemme: 'let me', "i'd": 'i would', "i'll": 'i will', "i've": 'i have', "i'm": 'i am', "let's": 'let us', lets: 'let us', "what's": 'what is', whats: 'what is', "how's": 'how is',
  "don't": 'do not', dont: 'do not', "can't": 'can not', cannot: 'can not', "won't": 'will not',
  "rosé": 'rose', "rosés": 'roses', firework: 'fireworks',
};

/** One slip apart: a letter wrong, missing, doubled or swapped with the next. */
function oneOff(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1 || a === b) return a === b;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  let j = 0;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  const x = a.slice(i, a.length - j), y = b.slice(i, b.length - j);
  return (x.length <= 1 && y.length <= 1) || (x.length === 2 && x === y[1] + y[0]);
}
const NEAR = ['schedule', 'tomorrow', 'tonight', 'midnight', ...DAYS, ...MONTHS.filter((m) => m.length > 5)];
const REAL = new Set(['sundae', 'sundaes', 'mondays', 'fridays', 'sundays', 'tuesdays', 'thursdays', 'saturdays', 'wednesdays', 'midnights', 'insight', 'funday', 'fundays']);

// In order: am/pm, 2026-12-28, 12/28, $50, 28th, 8:30, 5k, numbers, words, signs.
// No lookbehind anywhere in this folder: iPhones before iOS 16.4 cannot read it.
const KINDS: [string, string][] = [
  ['qa', 'q\\s?(?:&|and|n)\\s?a\\b'],
  ['ap', '[ap]\\.?\\s?m\\b\\.?'], ['date', '\\d{4}-\\d{1,2}-\\d{1,2}(?!\\d)|\\d{1,2}\\/\\d{1,2}(?:\\/\\d{2,4})?(?!\\d)'],
  ['usd', '\\$\\s?\\d[\\d,]*(?:\\.\\d{1,2})?(?:k\\b)?'], ['ord', '\\d{1,2}(?:st|nd|rd|th)\\b'], ['clock', '\\d{1,2}[:.]\\d{2}(?!\\d)'],
  ['k', '\\d+(?:\\.\\d+)?k\\b'], ['num', '\\d{1,3}(?:,\\d{3})+(?!\\d)|\\d+(?:nite|morrow)?'],
  ['word', "[\\p{L}\\p{M}]+(?:['’][\\p{L}\\p{M}]+)*"], ['sign', '[£€&@–-]'],
];
const TOKEN = new RegExp(KINDS.map(([, re]) => `(${re})`).join('|'), 'giu');

export function listen(raw: string): Heard {
  const found = [...raw.matchAll(TOKEN)];
  const words: Heard['words'] = [];
  let norm = '';
  found.forEach((m, i) => {
    const kind = KINDS[m.slice(1).findIndex((x) => x !== undefined)][0];
    const t = m[0].toLowerCase().replace(/’/g, "'");
    const before = i ? found[i - 1][0].toLowerCase() : '';
    const after = found[i + 1]?.[0].toLowerCase() ?? '';
    let w: string;
    if (kind === 'qa') w = 'qanda';
    else if (kind === 'ap') w = `${t[0]}m`;
    else if (kind === 'date') w = t;
    else if (kind === 'usd' || kind === 'k') { const n = Number(t.replace(/[$,\sk]/g, '')) * (t.endsWith('k') ? 1000 : 1); w = `${kind === 'usd' ? '$' : ''}${n}`; }
    else if (kind === 'ord') w = `${parseInt(t, 10)}th`;
    else if (kind === 'clock') w = t.replace('.', ':');
    else if (kind === 'num') w = SAME[t] ?? t.replace(/,/g, '');
    else if (kind === 'sign' && (t === '-' || t === '–')) w = /\d$|^[ap]\.?m/.test(before) && /^\d/.test(after) ? 'to' : '';
    else if (t === 'ate' && /^(at|around|about|tonight|today|tomorrow|.*day)$/.test(before)) w = '8';
    else if (before === 'at' && /^(to|too|for|won)$/.test(t) && (!after || /^[ap]\.?\s?m/.test(after))) w = t === 'won' ? '1' : t === 'for' ? '4' : '2';
    else if (t in NUMBERS) w = String(NUMBERS[t]);
    else if (ORDINALS.includes(t)) w = `${ORDINALS.indexOf(t) + 1}th`;
    else w = SAME[t] ?? (t.length >= 6 && !REAL.has(t) ? NEAR.find((n) => oneOff(t, n)) ?? t : t);
    if (!w) return;
    if (norm) norm += ' ';
    words.push({ n: [norm.length, norm.length + w.length], r: [m.index!, m.index! + m[0].length] });
    norm += w;
  });
  return { raw, norm, words };
}

/** The words as written, for a stretch of the matching line. */
export function rawOf(h: Heard, from: number, to: number): string {
  const hit = h.words.filter((w) => w.n[0] < to && w.n[1] > from);
  return hit.length ? h.raw.slice(hit[0].r[0], hit[hit.length - 1].r[1]) : '';
}

/** Blanks out a stretch, keeping every other place where it was. */
export const blank = (s: string, from: number, to: number) => s.slice(0, from) + '#'.repeat(Math.max(0, to - from)) + s.slice(to);

const BIG: Record<string, number> = { thousand: 1e3, million: 1e6, billion: 1e9 };
/** A number at the start of `s`, digits or words ("2 100 50" for "two hundred fifty"). */
export function readNumber(s: string): { value: number; length: number } | null {
  const m = /^\$?(?:\d+(?:\.\d+)?|a(?= (?:hundred|thousand|million|billion)\b)|hundred|thousand|million|billion|and (?=\d))(?: (?:\d+|hundred|thousand|million|billion|and(?= \d)))*/.exec(s);
  if (!m || m[0].startsWith('and')) return null;
  const parts = m[0].replace('$', '').split(' ').filter((p) => p !== 'and');
  if (parts.length === 1 && !Number.isNaN(Number(parts[0]))) return { value: Number(parts[0]), length: m[0].length };
  let sum = 0, now = 0, last = Infinity;
  for (const p of parts) {
    if (p === 'hundred') { now = (now || 1) * 100; last = 100; }
    else if (BIG[p]) { sum += (now || 1) * BIG[p]; now = 0; last = BIG[p]; }
    else if (p === 'a') now = 1;
    else {
      const n = Number(p);
      if (n >= last || (last < 20)) return null; // "20 30" is not a number
      now += n; last = n;
    }
  }
  return { value: sum + now, length: m[0].length };
}

const NOT_A_NAME = new Set(('schedule set setup show shows stream streams session start starting started for from first this the that then time tomorrow tonight today with make me my mine move at to maybe say said mean meant '
  + 'saturday sunday monday tuesday wednesday thursday friday following second sixth seventh sixteenth thirteenth third week was well wait which what when would tutorial talk friend friends').split(' '));
/**
 * Is this weekday part of a name, like "Taco Tuesday" or "Sunday Funday"?
 * `day`: it is, and the show is on that day. `only`: it is, and says nothing about the day.
 */
export function namesTheShow(line: string, at: number, day: string): '' | 'day' | 'only' {
  const prev = /([^\s#]+) $/.exec(line.slice(0, at))?.[1] ?? '';
  if (/^ funday\b/.test(line.slice(at + day.length))) return 'day';
  if (day === 'friday' && /^(?:black|good)$/.test(prev)) return 'only';
  return prev.length > 2 && prev[0] === day[0] && !NOT_A_NAME.has(prev) ? 'day' : '';
}
