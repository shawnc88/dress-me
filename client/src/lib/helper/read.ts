import { GIFTS } from '../liveEffects/catalog';
import type { Tally } from '../studio/calc';
import { DAYS, MONTHS, blank, listen, namesTheShow, rawOf, readNumber, type Heard } from './words';
import { readWhen, type When } from './when';

/**
 * The built-in reader: plain code, no server, no cost. It says what someone
 * asked for only when it is sure; otherwise `unsure`, never a guess.
 */

export type PeriodId = 'today' | 'yesterday' | 'week' | 'lastweek' | 'month' | 'lastmonth' | 'year' | 'day' | 'since' | 'days';
export interface PeriodRef { id: PeriodId; /** for 'days' */ n?: number; /** 0 is Sunday, for 'day' and 'since' */ weekday?: number; /** "last Friday", said on a Friday, is not today */ last?: boolean }

export type NoWhy = 'other' | 'stop' | 'future' | 'someone' | 'pershow' | 'bygift' | 'currency' | 'members' | 'booked';

export type Reading =
  | { kind: 'schedule'; when: When; title: string; also?: boolean }
  | { kind: 'golive'; title: string; also?: boolean }
  | { kind: 'nowlater'; title: string }
  | { kind: 'earned'; period: PeriodRef | null; /** a period was named, but not one we can add up */ odd?: boolean }
  | { kind: 'balance' }
  | { kind: 'need'; gift: string | null; dollars: number | null; more?: boolean }
  | { kind: 'worth'; tally: Tally }
  | { kind: 'no'; why: NoWhy }
  | { kind: 'unsure' };

export const MAX_TITLE = 100;
export const MAX_DOLLARS = 1_000_000;

// ── Gifts ──

const GIFT_WORDS: [RegExp, string][] = [
  // By the name on the screen, and by the name it is kept under.
  ...GIFTS.map((g): [RegExp, string] => [new RegExp(`\\b(?:${g.id.replace(/s$/, '')}|${g.label.toLowerCase().replace(/s$/, '')})s?\\b`), g.id]),
  [/\bhallows?\b|\bhalloes\b/, 'halo'],
  [/\b(?:rosie|rosies|rows|roads)\b/, 'rose'],
];
export function giftIn(line: string): string | null {
  const hits = new Set(GIFT_WORDS.filter(([re]) => re.test(line)).map(([, id]) => id));
  return hits.size === 1 ? [...hits][0] : null;
}

// ── Title ──

const QUOTED = /["“”]([^"“”]{1,200})["“”]/;
const MARK = /\b(?:called|titled|named|entitled|title it|call it|name it|with (?:the )?title(?: of)?|the title is|title is|title should be|the title should be|title)\b/;
const EMPTY = new Set(('live show shows stream streams streaming event session thing something it 1 me us my our a an the another new next one for to go going in up on at of with please '
  + 'time slot be do doing have host want would like i we you can could need lets let start from and just now right away so that this quick little will am is some okay ok hey hi hello today '
  + 'schedule book plan set add put down create make reserve um uh er also then really maybe sometime later soon by around about page screen camera take open launch begin').split(' '));
/** Left over from a day or a time that was not understood. Never a title by themselves. */
const NOISE = new Set(['class', 'thing', '1th', '2', 'hours', 'minutes', 'days', 'weeks', 'week', 'month', 'year', 'morning', 'afternoon', 'evening', 'night', 'late', 'early', ...MONTHS]);
const NOUN = 'live|show|class|session|stream|lesson|workshop|party|hangout|tutorial|concert|set|battle';

const tidy = (t: string) => {
  let s = t.replace(/\s+/g, ' ').replace(/^[\s,.:;"“”'‘’–-]+|[\s,.:;"“”‘–-]+$/g, '').replace(/\s*(?:,?\s*(?:please|thanks|thank you))$/i, '').trim();
  if (s.length > MAX_TITLE) s = s.slice(0, MAX_TITLE + 1).replace(/\s+\S*$/, '').slice(0, MAX_TITLE);
  return s && s[0].toUpperCase() + s.slice(1);
};

/** The words that name the show, as they were written. */
function topicOf(h: Heard, rest: string): string {
  const runs = [...rest.matchAll(/[^#]+/g)];
  for (const run of runs) {
    const from = run.index!;
    const text = run[0];
    const about = /\b(?:about|on the topic of|where i|where we) (.+)$/.exec(text);
    if (about) {
      const start = from + about.index + about[0].length - about[1].length;
      const words = about[1].replace(/ (?:on|for|at|from|and|starting)\s*$/, '');
      if (words.trim() && !words.split(' ').every((w) => EMPTY.has(w))) return tidy(rawOf(h, start, start + words.length));
    }
  }
  for (const run of runs) {
    let words = [...run[0].matchAll(/\S+/g)].map((m) => ({ w: m[0], at: run.index! + m.index! }));
    const verb = words.map((x) => x.w).findIndex((w) => /^(?:schedule|book|plan|do|host|have|doing|add|put)$/.test(w));
    if (verb >= 0) words = words.slice(verb + 1);
    // Away from the verb, only words that end in "class", "show" and so on are a title.
    else if (!new RegExp(`\\b(?:${NOUN})s?\\b`).test(run[0])) continue;
    const drop = (w: string) => EMPTY.has(w) && !['live', 'show', 'session', 'stream'].includes(w);
    while (words.length && drop(words[0].w) && !(words[0].w === 'new' && /^year/.test(words[1]?.w ?? ''))) words.shift();
    // "Story time", but not "at that time".
    const named = () => words.length > 1 && words[words.length - 1].w === 'time' && !EMPTY.has(words[words.length - 2].w);
    while (words.length && drop(words[words.length - 1].w) && !named()) words.pop();
    // "live makeup tutorial": the live is what it is, not what it is called.
    while (words.length > 1 && ['live', 'show', 'stream', 'session'].includes(words[0].w)) { words.shift(); while (words.length && drop(words[0].w)) words.shift(); }
    if (words.length && !words.every(({ w }) => EMPTY.has(w) || NOISE.has(w))) {
      const last = words[words.length - 1];
      return tidy(rawOf(h, words[0].at, last.at + last.w.length));
    }
  }
  return '';
}

/** Takes the title out of the line, so the words in it are not read as a day or a time. */
function takeTitle(h: Heard, now: Date, locale?: string): { title: string; rest: string } {
  const q = QUOTED.exec(h.raw);
  if (q) {
    const [a, b] = [q.index, q.index + q[0].length];
    const inside = h.words.filter((w) => w.r[0] >= a && w.r[1] <= b);
    let rest = h.norm;
    if (inside.length) rest = blank(rest, inside[0].n[0], inside[inside.length - 1].n[1]);
    const mark = MARK.exec(rest);
    if (mark) rest = blank(rest, mark.index, mark.index + mark[0].length);
    return { title: tidy(q[1]), rest };
  }
  const m = MARK.exec(h.norm);
  if (!m) return { title: '', rest: h.norm };
  const head = h.norm.slice(0, m.index);
  const from = m.index + m[0].length;
  // "called Tea and tell my fans": the title ends where the errand starts.
  const errand = TELL.exec(h.norm.slice(from));
  const tail = errand && errand.index > 0 ? h.norm.slice(from, from + errand.index) : h.norm.slice(from);
  const after = h.norm.slice(from + tail.length);
  if (!tail.trim()) return { title: '', rest: blank(h.norm, m.index, from) };
  // "called Cooking with Mia for Friday at 8 pm": the day and the time at the
  // end belong to the show, unless they were given before the title.
  const had = readWhen(head, now, { locale });
  const hasDay = !!had.days.length || !!had.dayUnclear || !!had.exact || !!had.loose, hasTime = !!had.time || !!had.timeUnclear || !!had.exact;
  let cut = tail.length;
  if (!hasDay || !hasTime) {
    const starts = [...tail.matchAll(/ \S+/g)].map((x) => x.index! + 1).filter((i) => i > 1);
    for (const i of starts) {
      // "Game night", "Taco Tuesday": the word belongs to the name before it.
      const word = tail.slice(i).split(' ')[0];
      if (/^(?:morning|afternoon|evening|night)$/.test(word) || (DAYS.includes(word) && namesTheShow(tail, i, word))) continue;
      const end = tail.slice(i);
      const w = readWhen(end, now, { locale });
      const all = !w.rest.replace(/#/g, '').replace(/\b(?:on|for|at|and|please|starting|from|in|the)\b/g, '').trim();
      const adds = (!hasDay && (w.days.length || w.dayUnclear || w.exact || w.loose)) || (!hasTime && (w.time || w.timeUnclear || w.exact));
      const repeats = (hasDay && w.days.length) || (hasTime && w.time);
      if (all && adds && !repeats) { cut = i; break; }
    }
  }
  const title = tidy(rawOf(h, from, from + cut));
  let rest = blank(h.norm, m.index, from + cut);
  // "called Taco Tuesday at 7 pm" is on a Tuesday, unless another day is given.
  const own = new RegExp(`(?:^|.* )(${DAYS.join('|')})(?: funday)?$`).exec(tail.slice(0, cut).trimEnd());
  const other = readWhen(`${tail.slice(cut)}${after}`, now, { locale });
  if (own && !hasDay && !other.days.length && !other.dayUnclear && !other.loose && !other.exact) {
    const start = from + tail.slice(0, cut).lastIndexOf(own[1]);
    if (namesTheShow(h.norm, start, own[1]) === 'day') rest = rest.slice(0, start) + own[1] + rest.slice(start + own[1].length);
  }
  return { title, rest };
}

// ── Money ──

const FOREIGN = /\b(?:pounds|euros|pesos|yen|rupees|naira|reais|cad|aud|quid)\b/;

function dollarsIn(line: string, skipGiftCount = true): number | null {
  const found: number[] = [];
  for (let i = 0; i < line.length; i++) {
    if (i && line[i - 1] !== ' ') continue;
    const n = readNumber(line.slice(i));
    if (!n) continue;
    const after = line.slice(i + n.length).trim();
    const sure = line[i] === '$' || /^dollars\b/.test(after);
    if (!sure && skipGiftCount && (giftIn(after.split(' ')[0] ?? '') || /^(?:days|weeks|months|hours|minutes|th|%)\b/.test(after))) { i += n.length; continue; }
    // "$20 50 cents"
    const cents = /^dollars (?:and )?(\d{1,2}) cents\b/.exec(after);
    found.push(n.value + (cents ? Number(cents[1]) / 100 : 0));
    i += n.length + (cents ? cents[0].length + 1 : 0);
  }
  return found.length === 1 ? found[0] : null;
}

function tallyIn(line: string): Tally | null {
  const t: Tally = {};
  let any = false;
  for (let i = 0; i < line.length; i++) {
    if (i && line[i - 1] !== ' ') continue;
    const one = /^(?:a|an|each|per) (?=\S)/.exec(line.slice(i));
    const n = readNumber(line.slice(i)) ?? (one ? { value: 1, length: one[0].length - 1 } : null);
    if (!n) continue;
    const word = line.slice(i + n.length).trim().split(' ')[0] ?? '';
    const gift = giftIn(word);
    if (gift && Number.isInteger(n.value) && n.value > 0) { t[gift] = (t[gift] ?? 0) + n.value; any = true; i += n.length; }
  }
  return any ? t : null;
}

const ODD = /\b(?:in|since|for|during|on) (?:january|february|march|april|may|june|july|august|september|october|november|december|christmas|the \d+th)\b|\blast year\b|\b\d+th\b|\blast (?:weekend|night)\b|\bthis (?:morning|weekend)\b|\bwhile i was\b/;

function periodIn(line: string): { period: PeriodRef | null; odd?: boolean } {
  // A stretch with two ends, or one end that is not a weekday: not one we add up.
  const named = new Set([...line.matchAll(new RegExp(`\\b(?:${DAYS.join('|')})\\b`, 'g'))].map((m) => m[0]));
  if (named.size > 1 || /\b(?:between|through|until|up to)\b|\b(?:before|after|by) (?!tax|taxes|fee|fees|the fee)|\bto (?:today|yesterday|now|the)\b/.test(line)
    || /\b(?:every|each)\b/.test(line) || (/\blast week\b/.test(line) && /\bthis week\b/.test(line))
    || new RegExp(`\\b(?:to|from) (?:last |this )?(?:${DAYS.join('|')})\\b`).test(line)
    || new RegExp(`\\bsince (?!(?:last |this |on )*(?:${DAYS.join('|')}|today)\\b)`).test(line)) return { period: null, odd: true };
  const day = new RegExp(`\\b(since )?(?:on )?(last |this )?(${DAYS.join('|')})\\b`).exec(line);
  const span = /\b(?:last|past|in the last|in the past) (\d{1,3}) (days|weeks)\b/.exec(line);
  const hits: PeriodRef[] = [];
  if (span) hits.push({ id: 'days', n: Number(span[1]) * (span[2] === 'weeks' ? 7 : 1) });
  if (day) hits.push({ id: day[1] ? 'since' : 'day', weekday: DAYS.indexOf(day[3]), ...(day[2] === 'last ' && { last: true }) });
  if (/\b(?:today|tonight)\b/.test(line)) hits.push({ id: 'today' });
  if (/\byesterday\b/.test(line)) hits.push({ id: 'yesterday' });
  if (/\b(?:this|past|current) weeks?\b|\bthe week\b|\bweekly\b/.test(line)) hits.push({ id: 'week' });
  else if (/\b(?:in|over|during|for|within|from) the (?:last|past) week\b/.test(line)) hits.push({ id: 'week' });
  else if (/\blast weeks?\b/.test(line)) hits.push({ id: 'lastweek' });
  if (/\b(?:this|current) month\b|\bmonthly\b/.test(line)) hits.push({ id: 'month' });
  if (/\bpast month\b|\b(?:in|over|during|for|within) the last month\b/.test(line)) hits.push({ id: 'days', n: 30 });
  else if (/\blast month\b/.test(line)) hits.push({ id: 'lastmonth' });
  if (/\bthis year\b/.test(line)) hits.push({ id: 'year' });
  if (ODD.test(line) || hits.length > 1 || (span && (hits[0].n! < 1 || hits[0].n! > 366))) return { period: null, odd: true };
  return { period: hits[0] ?? null };
}

function money(line: string): Reading | null {
  const asks = /\b(?:how (?:much|many)|what|show me|tell me|did i|have i|do i|can i)\b/.test(line);
  const gift = giftIn(line);
  const anyGift = GIFT_WORDS.some(([re]) => re.test(line)) || /\bgifts?\b/.test(line);
  const first = /\b(?:i|we|me|my|our|us)\b/.test(line);
  const earns = /\b(?:make|made|making|earn|earned|earning|earnings|income|brought in|bring in|take in|took in|got paid|pulled in)\b/.test(line);

  if (FOREIGN.test(line) && (asks || earns || anyGift)) return { kind: 'no', why: 'currency' };

  // Someone else's money is not ours to tell.
  if (/\bhow much (?:money )?(?:did|does|has|have|is|are|do) (?!i\b|we\b|my\b|our\b|a\b|an\b|the\b|\d|it\b|1\b)\S+(?: \S+)? (?:make|made|earn|earned|making|earning)\b/.test(line)
    || /\bhow much (?:does|do) (?:the app|be with me|other|creators|people)\b/.test(line)) return { kind: 'no', why: 'someone' };
  if (/\b(?:tiktok|youtube|twitch|instagram|bigo|onlyfans|facebook)\b/.test(line) && (asks || earns)) return { kind: 'no', why: 'other' };

  // "How many roses to make $50?"
  if (anyGift && /\bhow many\b/.test(line)) {
    const goal = /\b(?:to|make|makes|get|earn|reach|hit|need|needed|for|is|are|equal|equals|until|before|take|takes|in|does|do)\b/.test(line);
    if (/\b(?:did|have) (?:i|we) (?:get|got|gotten|receive|received|been)\b|\bsent me\b|\bwas i\b/.test(line)) return { kind: 'no', why: 'other' };
    const dollars = dollarsIn(line);
    if (goal && (dollars !== null || /\b(?:make|earn|dollars|money)\b/.test(line))) return { kind: 'need', gift, dollars: dollars !== null && dollars > 0 && dollars <= MAX_DOLLARS ? dollars : null, more: /\bmore\b/.test(line) || undefined };
  }
  if (gift && /\bwhat (?:does|would|will) it take\b/.test(line)) return { kind: 'need', gift, dollars: dollarsIn(line) };

  // "$50 in roses"
  if (gift && !/\bhow much\b/.test(line) && /^(?:\S+ ){0,3}(?:to (?:make|get|earn)|in)\b/.test(line) && !/\b(?:send|give|gift|buy)\b/.test(line)) {
    const dollars = dollarsIn(line);
    if (dollars && dollars <= MAX_DOLLARS) return { kind: 'need', gift, dollars };
  }

  // "How much is 20 roses?"
  if (anyGift && (/\bhow much\b/.test(line) || /\bworth\b|\bin (?:dollars|money)\b|\bwhat (?:is|are|do|does|would)\b/.test(line)) && !/\b(?:(?:did|have) (?:i|we)|spend|spent|send|cost|costs|price|buy)\b/.test(line)) {
    const tally = tallyIn(line) ?? (gift && !/\d/.test(line) ? { [gift]: 1 } : null);
    if (tally) return { kind: 'worth', tally };
  }

  if (/\b(?:spend|spent|buy|bought|owe|cost|costs|price|charge|fee|fees|tax|taxes|cut)\b/.test(line)) return null;

  if (/\b(?:my |the )?balance\b|\bon hold\b|\bhow much (?:money )?(?:do|have) (?:i|we) (?:have|got)\b(?! (?:to|made|make|earned))|\bhow much (?:money )?(?:can|could) (?:i|we) (?:cash|take|withdraw|pull|get out)\b|\bwhat can i (?:cash|take) out\b|\bavailable to (?:cash|take|withdraw)\b/.test(line)) return { kind: 'balance' };

  if (/\b(?:will|would|going to|can|could|should|might|gonna) (?:i|we) (?:\S+ )?(?:make|earn)\b|\b(?:i|we) (?:will|would|can|could|might|am going to|are going to) (?:\S+ )?(?:make|earn)\b|\b(?:tomorrow|next (?:week|month|year))\b/.test(line) && (asks || earns) && earns) return { kind: 'no', why: 'future' };

  const mine = /\b(?:my earnings|my income|money i made|what i made|what i earned|what did (?:i|we) (?:make|earn)|what have (?:i|we) (?:made|earned))\b/.test(line);
  const howMuch = /\bhow (?:much|many dollars)\b/.test(line) && (earns || /\b(?:get|got|gotten|money|receive|received)\b/.test(line)) && first;
  const doing = /\bhow (?:much|is|are)\b.*\b(?:my earnings|my money|money)\b/.test(line) && first;
  const alone = /^(?:earnings|earned|income|money(?: made)?)\b/.test(line) && line.split(' ').length <= 5;
  const purse = asks && /\bmy money\b/.test(line);
  const did = /\b(?:did|have) (?:i|we) (?:make|made|earn|earned) (?:any|much|a lot)?(?: of)? ?(?:money)?\b/.test(line);
  if (mine || howMuch || doing || alone || did || purse) {
    if (/\b(?:members?|memberships?|subs|subscribers?|subscriptions?|ads|sponsors?|sponsorships?|merch|tickets?)\b/.test(line)) return { kind: 'no', why: 'members' };
    if (GIFT_WORDS.some(([re]) => re.test(line))) return { kind: 'no', why: 'bygift' };
    if (/\b(?:last|latest|this|my|that|each|per|the) (?:\S+ )?(?:live|show|stream|class)s?\b/.test(line)) return { kind: 'no', why: 'pershow' };
    if (/\b(?:ever|all time|in total|altogether|so far in life)\b/.test(line)) return { kind: 'earned', period: null, odd: true };
    return { kind: 'earned', ...periodIn(line) };
  }
  return null;
}

// ── What was asked ──

const BOOK = /\b(?:schedule|book|plan|reserve|set up|set me up|put (?:me |us )?(?:down|in)|pencil(?: me)? in)\b/;
const LIVE = new RegExp(`\\b(?:${NOUN})\\b`);
const GO = /\b(?:go|going|get|be|getting|start|begin|do|doing|host|hosting|have|having|put me|take me|open|launch) (?:(?:on|a|an|my|the|me|new|another|quick|little|to|up|this|lie) )*(?:live|air|show|stream|streaming|camera|class)\b|\bgo lie\b/;
const NOT_THIS = /\b(?:send|message|text|dm|email|post|tweet|share|gift|cash|withdraw|payout|transfer|delete|cancel|remove|block|ban|mute|change|edit|update|move|push back|postpone|reschedule|turn (?:on|off)|enable|disable|buy|refund|invite|follow|unfollow|end|remind|tell|announce|notify|pay)\b/;
const ALSO = /\b(?:and|then) (?:then )?(?:also )?(?:send|message|text|dm|email|post|tweet|share|tell|announce|notify|invite|remind)\b(?:(?! (?:on|for|at|every|next|this|tomorrow|tonight|today|sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b)[^#])*/;
/** The same, said straight after a title. It has to be told to someone: "Show and Tell" is a name. */
const TELL = / (?:and|then) (?:then )?(?:also )?(?:send|message|text|dm|email|post|tweet|share|tell|announce|notify|invite|remind)\b(?: (?:my|the|all|to|it|on|about|a|out|in|of))* (?:fans|followers|people|everyone|everybody|subscribers|members|viewers|friends|them|community|group|tiktok|instagram|twitter|facebook|x|post|text|email|message|reminder)\b/;

export function read(raw: string, now: Date, opts: { locale?: string } = {}): Reading {
  const h = listen(raw.slice(0, 500));
  const line = h.norm;
  if (!line) return { kind: 'unsure' };

  if (/^(?:never ?mind|cancel|stop|no|nope|nothing|forget it|forget that|go back)$/.test(line)) return { kind: 'no', why: 'stop' };

  const booking = BOOK.exec(line);
  const going = GO.exec(line);
  // Money first, unless the first thing said was to book something.
  if (!(booking && booking.index < 25) && !/^(?:go|going) live\b/.test(line)) {
    const m = money(line);
    if (m) return m;
  }

  let { title, rest } = takeTitle(h, now, opts.locale);
  const plain = rest;
  const also = ALSO.exec(rest);
  if (also && (booking || going)) rest = blank(rest, also.index, also.index + also[0].length);

  if (/\b(?:do not|never|not going to)\b/.test(plain) && (booking || going)) return { kind: 'no', why: 'stop' };
  if (/\b(?:my|the|that|this) (?:\S+ ){0,3}(?:show|live|stream|class|booking)\b/.test(plain) && /\b(?:cancel|delete|remove|move|change|edit|reschedule|postpone|push)\b/.test(plain)) return { kind: 'no', why: 'booked' };
  if (/\b(?:schedule|book|plan) (?:me )?(?:a|an|my|the|some)? ?(?:post|message|text|email|meeting|call|reel|story(?! time)|appointment|reminder|payout|payment|dm|video|flight|table|cash ?out|withdrawal|transfer|refund)s?\b/.test(rest)) return { kind: 'no', why: 'other' };
  const no = NOT_THIS.exec(rest);
  const start = Math.min(booking?.index ?? Infinity, going?.index ?? Infinity);
  if (no && no.index < start) return { kind: 'no', why: 'other' };
  if (/\b(?:when|what time|which day|what day) (?:should|is|are|was|do|did)\b|^(?:should|is|are|was|did|does|who|why|where)\b/.test(plain)) return { kind: 'unsure' };

  const when = readWhen(rest, now, { locale: opts.locale });
  const hasDay = !!when.days.length || !!when.dayUnclear || !!when.loose || !!when.exact || when.problem === 'pastday' || when.problem === 'noday';
  const hasTime = !!when.time || !!when.timeUnclear || !!when.exact;
  const later = hasDay || hasTime || !!when.weekly || !!when.problem || !!when.part;
  const nowWord = /\b(?:now|right away|immediately|asap|straight away)\b/.test(plain);
  title ||= topicOf(h, when.rest);
  const extra = also ? { also: true } : {};

  if (booking) {
    const thing = LIVE.test(plain) || later || !!title || /^(?:please |can you |could you |i want to |i would like to |help me )*(?:schedule|book|plan)(?: (?:it|something|1|me|me in))?$/.test(plain);
    if (!thing) return { kind: 'unsure' };
    if (nowWord && !later) return { kind: 'nowlater', title };
    return { kind: 'schedule', when, title, ...extra };
  }
  if (going) {
    if (nowWord && !later) return { kind: 'golive', title, ...extra };
    if (when.days.length === 1 && !when.tonight && !hasTime && !when.part && !when.weekly && /\btoday\b/.test(plain)) return { kind: 'nowlater', title };
    if (later) return { kind: 'schedule', when, title, ...extra };
    return { kind: 'golive', title, ...extra };
  }
  // "Live Friday at 8", "cooking class tomorrow 7pm"
  if (LIVE.test(plain) && later && (hasDay || hasTime)) return { kind: 'schedule', when, title, ...extra };
  if (/^(?:live|live now|i am live|on air|air|camera)$/.test(plain)) return { kind: 'nowlater', title };
  // "Friday at 8" and nothing else
  if (hasDay && hasTime && !when.rest.replace(/#|\b(?:on|at|for|please|and)\b/g, '').trim()) return { kind: 'schedule', when, title, ...extra };
  return { kind: 'unsure' };
}

/** An amount given as the answer to "how much would you like to make?" */
export function readDollars(raw: string): number | null {
  const n = dollarsIn(listen(raw).norm, false);
  return n !== null && n > 0 && n <= MAX_DOLLARS ? n : null;
}
export const readPeriod = (raw: string) => periodIn(listen(raw).norm);
export const readGift = (raw: string) => giftIn(listen(raw).norm);

/** A title given as the answer to "what is it called?": their words, without "call it". */
export function readTitle(raw: string): string {
  const h = listen(raw);
  const m = /^(?:(?:please |just |lets |let us )?(?:call it|name it|title it|it is called|it is|the title is|title is)|(?:called|titled))\b ?/.exec(h.norm);
  return tidy(m && m[0].length < h.norm.length ? rawOf(h, m[0].length, h.norm.length) : raw);
}
