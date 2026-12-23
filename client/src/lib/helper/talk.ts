import { GIFTS_BY_COST, getGift } from '../liveEffects/catalog';
import { formatShow } from '../shows';
import type { Tally } from '../studio/calc';
import { DAYS, listen } from './words';
import { MAX_TITLE, read, readDollars, readGift, readPeriod, readTitle, type PeriodRef, type Reading } from './read';
import { moment, plus, readWhen, same, weekdayOf, ymd, type Half, type Part, type When, type Ymd } from './when';

/**
 * The conversation: one thing said, one answer. Everything here is worked out
 * on the phone. Nothing is booked or opened from here: a finished answer is
 * shown on a card and waits for a tap.
 */

/** A show has to be booked this far ahead, as on the schedule screen. */
export const LEAD_MIN = 10;
const MIN = 60_000;

export interface Draft {
  title: string;
  days: Ymd[];
  loose?: When['loose'];
  tonight?: boolean;
  weekly?: boolean;
  time?: { h: number; mi: number; half?: Half };
  part?: Part;
  exact?: number;
  /** They also asked for something this helper does not do. */
  also?: boolean;
  twice?: boolean;
}

export type Want = 'day' | 'whichday' | 'time' | 'half' | 'midnight' | 'title' | 'nowlater' | 'gift' | 'dollars' | 'period';

export type Pick =
  | { draft: Partial<Draft> }
  | { golive: true } | { later: true }
  | { gift: string } | { dollars: number } | { period: PeriodRef };
export interface Chip { label: string; pick: Pick; /** The weekday it stands for, so it can be said instead of tapped. */ wd?: number }

export interface Period { from: number; to: number; /** "In the last 7 days" */ label: string; /** "since Wed, Dec 16" */ span: string }

export type Turn =
  | { kind: 'start' }
  | { kind: 'ask'; want: Want; say: string; chips: Chip[]; again?: boolean }
  | { kind: 'schedule'; title: string; at: number; weekly: boolean; also?: boolean; twice?: boolean }
  | { kind: 'golive'; title: string; also?: boolean }
  | { kind: 'earned'; period: Period }
  | { kind: 'balance' }
  | { kind: 'need'; gift: string; dollars: number; more?: boolean }
  | { kind: 'worth'; tally: Tally }
  | { kind: 'no'; say: string; link?: { label: string; href: string }; examples?: boolean }
  /** Not sure. The same answer as `no` unless a second reader is switched on. */
  | { kind: 'unsure' };

export interface Talk {
  turn: Turn;
  draft?: Draft;
  /** Kept while a money question is open. */
  need?: { gift: string | null; dollars: number | null; more?: boolean };
}
export interface TalkOptions { locale?: string; /** For "Live with Mia", offered when they have no title. */ name?: string }

export const START: Talk = { turn: { kind: 'start' } };
export const CANT = "I can't do that yet.";

const no = (say: string, extra: Partial<Extract<Turn, { kind: 'no' }>> = {}): Talk => ({ turn: { kind: 'no', say, ...extra } });

// ── Saying days and times ──

const pad = (n: number) => String(n).padStart(2, '0');
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const fmt = (d: Ymd, o: Intl.DateTimeFormatOptions, locale?: string) => new Intl.DateTimeFormat(locale, o).format(new Date(d.y, d.m - 1, d.d, 12));
/** "today", "tomorrow", "Friday", "Friday, Jan 8" */
function dayWord(d: Ymd, now: Date, locale?: string, full = false): string {
  const today = ymd(now);
  if (!full && same(d, today)) return 'today';
  if (!full && same(d, plus(today, 1))) return 'tomorrow';
  const near = !full && [2, 3, 4, 5, 6].some((n) => same(d, plus(today, n)));
  return `${fmt(d, { weekday: 'long' }, locale)}${near ? '' : `, ${fmt(d, { month: 'short', day: 'numeric' }, locale)}`}`;
}
/** Hours the way they were said: "8" or "8:30". */
const hourWord = (t: { h: number; mi: number }) => `${t.h}${t.mi ? `:${pad(t.mi)}` : ''}`;
const clock = (t: { h: number; mi: number }, locale?: string) => formatShow(new Date(2026, 0, 5, t.h, t.mi).toISOString(), new Date(), locale).time;
const to24 = (h: number, half: 'am' | 'pm') => (h % 12) + (half === 'pm' ? 12 : 0);

// ── Working out what is still missing ──

function fromWhen(w: When, title: string, also?: boolean): Draft {
  const { days, loose, tonight, weekly, time, part, exact } = w;
  return { title, days, loose, tonight, weekly, time, part, exact, also };
}

const ask = (draft: Draft, want: Want, say: string, chips: Chip[] = []): Talk => ({ draft, turn: { kind: 'ask', want, say, chips } });

function askDay(draft: Draft, now: Date, o: TalkOptions, say: string): Talk {
  const today = ymd(now);
  const t = draft.time;
  // Today only when there is still a time left today that it could mean.
  const hours = !t ? [] : !t.half ? [t.h, t.h + 12] : t.half === 'pm' ? [to24(t.h, 'pm')] : t.half === 'am' ? [to24(t.h, 'am')] : t.half === '24' ? [t.h] : [24];
  const late = !t ? now.getHours() >= 23 : !hours.some((h) => new Date(today.y, today.m - 1, today.d, h, t.mi).getTime() >= now.getTime() + LEAD_MIN * MIN);
  const chips = [0, 1, 2, 3, 4].slice(late ? 1 : 0, late ? 5 : 4).map((n) => {
    const d = plus(today, n);
    return { label: cap(dayWord(d, now, o.locale)), pick: { draft: { days: [d], loose: undefined, tonight: undefined } } };
  });
  return ask({ ...draft, days: [], loose: undefined, tonight: undefined, exact: undefined }, 'day', say, chips);
}

function next(d: Draft, now: Date, o: TalkOptions): Talk {
  const soonest = now.getTime() + LEAD_MIN * MIN;
  let at = d.exact;
  let twice = false;

  if (at === undefined) {
    if (d.loose) {
      const today = ymd(now);
      if (d.loose === 'weekend') {
        const saturday = plus(today, (6 - weekdayOf(today) + 7) % 7);
        if (weekdayOf(today) === 0) return next({ ...d, loose: undefined, days: [today] }, now, o);
        return ask(d, 'whichday', 'Saturday or Sunday?', [saturday, plus(saturday, 1)].map((x) => ({ label: dayWord(x, now, o.locale, true), wd: weekdayOf(x), pick: { draft: { days: [x], loose: undefined } } })));
      }
      if (d.loose === 'nextweek') {
        const monday = plus(today, ((8 - weekdayOf(today)) % 7) || 7);
        return ask(d, 'whichday', 'Which day next week?', [0, 1, 2, 3, 4, 5, 6].map((n) => plus(monday, n)).map((x) => ({ label: fmt(x, { weekday: 'short', month: 'short', day: 'numeric' }, o.locale), wd: weekdayOf(x), pick: { draft: { days: [x], loose: undefined } } })));
      }
      return ask({ ...d, loose: undefined }, 'day', 'Which day next month? You can say "January 9".'.replace('January 9', fmt({ y: today.y, m: today.m + 1, d: 9 }, { month: 'long', day: 'numeric' }, o.locale)));
    }
    if (!d.days.length) return askDay(d, now, o, d.weekly ? 'Which day of the week?' : 'Which day?');
    if (d.days.length > 1) {
      const names = d.days.map((x) => cap(dayWord(x, now, o.locale, !same(x, ymd(now)))));
      const chips = d.days.map((x, i) => ({ label: names[i], wd: weekdayOf(x), pick: { draft: { days: [x] } } }));
      return ask(d, 'whichday', d.days.length === 2 ? `${names[0]}, or ${names[1]}?` : 'Which of these days?', chips);
    }
    const day = d.days[0];
    const isToday = same(day, ymd(now));
    if (!d.time) {
      const name = dayWord(day, now, o.locale);
      const on = d.tonight ? 'tonight' : isToday ? (d.part ? `this ${d.part}` : 'today') : `${name === 'tomorrow' ? name : `on ${name}`}${d.part && !name.includes(',') ? ` ${d.part}` : ''}`;
      return ask(d, 'time', `What time ${on}?`);
    }
    let { h, mi, half } = d.time;
    let on = day;
    const of = (dd: Ymd, hh: number) => new Date(dd.y, dd.m - 1, dd.d, hh, mi).getTime();
    const night = d.part === 'night';
    if (!half) {
      if (d.part === 'morning' && h !== 12) half = 'am';
      else if (d.part === 'afternoon' || (d.part === 'evening' && h !== 12)) half = 'pm';
      else if (night && h >= 5 && h !== 12) half = 'pm';
      else if (night && h < 5) half = 'am';
      else if ((night || d.part === 'evening' || d.part === 'morning') && h === 12) half = 'mid';
      else if (isToday && of(day, h % 12) < soonest && of(day, (h % 12) + 12) >= soonest) half = 'pm';
      else if (isToday && of(day, (h % 12) + 12) < soonest) return askDay(d, now, o, `${hourWord(d.time)} has already gone today. Which day instead?`);
      else {
        const choice = (x: 'am' | 'pm', label: string): Chip => ({ label, pick: { draft: { time: { h, mi, half: h === 12 && x === 'am' ? 'mid' : x } } } });
        return h === 12 && !mi
          ? ask(d, 'half', '12 noon, or 12 midnight?', [choice('pm', '12 noon'), choice('am', '12 midnight')])
          : ask(d, 'half', `${hourWord(d.time)} in the morning, or ${h === 12 || h < 5 ? 'in the afternoon' : h < 9 && h > 5 ? 'in the evening' : h === 5 ? 'in the afternoon' : 'at night'}?`, [choice('am', clock({ h: to24(h, 'am'), mi }, o.locale)), choice('pm', clock({ h: to24(h, 'pm'), mi }, o.locale))]);
      }
    }
    if (half === 'am' && h === 12 && !mi) half = 'mid';
    if (half === 'mid') {
      h = 0;
      if (d.tonight || night) on = plus(day, 1);
      else {
        const nights = ([[plus(day, -1), day], [day, plus(day, 1)]] as [Ymd, Ymd][]).filter(([, end]) => of(end, 0) >= soonest);
        if (nights.length === 1) on = nights[0][1];
        else if (nights.length) {
          return ask(d, 'midnight', 'Midnight at the end of which night?', nights.map(([start, end]) => {
            const m = moment(end, 0, mi);
            return { label: `${cap(dayWord(start, now, o.locale))} night`, wd: weekdayOf(start), pick: { draft: { exact: m === 'gap' ? of(end, 1) : m.at } } };
          }));
        }
      }
    } else if (half !== '24') {
      const small = half === 'am' && (h === 12 || h < 5);
      h = to24(h, half!);
      // "Friday night at 1 am" is already Saturday. Said after midnight, tonight may be now.
      if (night && small && !(d.tonight && of(day, h) >= soonest)) on = plus(day, 1);
    }
    const m = moment(on, h, mi);
    if (m === 'gap') return ask({ ...d, time: undefined, part: undefined }, 'time', `The clocks go forward then, so ${clock({ h, mi }, o.locale)} doesn't happen that day. What time instead?`);
    at = m.at;
    twice = m.twice;
    if (d.weekly && at < soonest) at = new Date(on.y, on.m - 1, on.d + 7, h, mi).getTime();
  }

  if (at < soonest) {
    if (d.exact !== undefined || at > now.getTime()) {
      return ask({ ...d, exact: undefined, time: undefined, days: d.days.length ? d.days : [ymd(now)] }, 'nowlater', 'A show has to be booked at least 10 minutes ahead. Go live now instead?', [
        { label: 'Go live now', pick: { golive: true } }, { label: 'Pick another time', pick: { later: true } },
      ]);
    }
    return askDay({ ...d }, now, o, 'That time has already gone. Which day instead?');
  }
  if (at > now.getTime() + 366 * 24 * 60 * MIN) return askDay({ ...d }, now, o, "That's more than a year away. Which day this year?");

  const ready: Draft = { ...d, exact: at, twice };
  if (!d.title) {
    const fallback = o.name ? `Live with ${o.name}`.slice(0, MAX_TITLE) : '';
    return ask(ready, 'title', "What's it called?", fallback ? [{ label: fallback, pick: { draft: { title: fallback } } }] : []);
  }
  return { draft: ready, turn: { kind: 'schedule', title: d.title, at, weekly: !!d.weekly, also: d.also, twice } };
}

function schedule(w: When, title: string, also: boolean | undefined, now: Date, o: TalkOptions, base?: Draft): Talk {
  const d = base ?? fromWhen(w, title, also);
  if (w.problem === 'often') return askDay({ ...d, weekly: undefined }, now, o, 'I can book one show, or the same show every week. Which day should it be?');
  if (w.problem === 'many') return askDay(d, now, o, 'I can book one show at a time. Which day is the first?');
  if (w.problem === 'zone') return ask({ ...d, time: undefined, part: undefined }, 'time', "I book in your own time. What time is that where you are?");
  if (w.problem === 'noday') return askDay({ ...d, days: [] }, now, o, "That day isn't on the calendar. Which day?");
  if (w.problem === 'pastday') return askDay({ ...d, days: [] }, now, o, 'That day has already gone. Which day instead?');
  if (w.timeUnclear && (d.days.length === 1 || d.exact)) return ask({ ...d, time: undefined }, 'time', 'I heard more than one time. When does it start?');
  return next(d, now, o);
}

// ── Money ──

const NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export function periodOf(p: PeriodRef, now: Date, locale?: string): Period {
  const today = ymd(now);
  const start = (d: Ymd) => new Date(d.y, d.m - 1, d.d).getTime();
  const say = (t: number) => new Intl.DateTimeFormat(locale, { weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(t));
  const end = now.getTime();
  const back = (n: number) => { const d = new Date(now); d.setDate(d.getDate() - n); return d.getTime(); };
  const since = (from: number, label: string): Period => ({ from, to: end, label, span: `since ${say(from)}` });
  switch (p.id) {
    case 'today': return { from: start(today), to: end, label: 'Today so far', span: say(end) };
    case 'yesterday': return { from: start(plus(today, -1)), to: start(today), label: 'Yesterday', span: say(start(plus(today, -1))) };
    // The studio's "This week's names" counts the last 7 days, so this does too.
    case 'week': return since(end - 7 * 24 * 60 * MIN, 'In the last 7 days');
    case 'lastweek': return { from: end - 14 * 24 * 60 * MIN, to: end - 7 * 24 * 60 * MIN, label: 'The 7 days before this week', span: `${say(back(14))} to ${say(back(7))}` };
    case 'month': return since(new Date(today.y, today.m - 1, 1).getTime(), 'This month so far');
    case 'lastmonth': {
      const from = new Date(today.y, today.m - 2, 1);
      return { from: from.getTime(), to: new Date(today.y, today.m - 1, 1).getTime(), label: 'Last month', span: new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(from) };
    }
    case 'year': return since(new Date(today.y, 0, 1).getTime(), 'This year so far');
    case 'days': return since(end - (p.n ?? 7) * 24 * 60 * MIN, p.n === 1 ? 'In the last 24 hours' : `In the last ${p.n} days`);
    case 'day': case 'since': {
      const gap = (weekdayOf(today) - p.weekday! + 7) % 7;
      const d = plus(today, -gap);
      if (p.id === 'since') return since(start(d), `Since ${NAMES[p.weekday!]}`);
      return { from: start(d), to: gap ? start(plus(d, 1)) : end, label: gap ? `On ${NAMES[p.weekday!]}` : 'Today so far', span: say(start(d)) };
    }
  }
}

const PERIODS: Chip[] = [
  { label: 'Today', pick: { period: { id: 'today' } } }, { label: 'This week', pick: { period: { id: 'week' } } },
  { label: 'This month', pick: { period: { id: 'month' } } }, { label: 'Last month', pick: { period: { id: 'lastmonth' } } },
];
const askPeriod = (odd?: boolean): Talk => ({ turn: { kind: 'ask', want: 'period', say: odd ? "I can't add up that stretch yet. Which of these?" : 'For which days?', chips: PERIODS } });

function need(n: NonNullable<Talk['need']>): Talk {
  if (!n.gift) return { need: n, turn: { kind: 'ask', want: 'gift', say: 'Which gift?', chips: GIFTS_BY_COST.map((g) => ({ label: g.label, pick: { gift: g.id } })) } };
  if (!n.dollars) return { need: n, turn: { kind: 'ask', want: 'dollars', say: 'How much would you like to make?', chips: [20, 50, 100, 500].map((x) => ({ label: `$${x}`, pick: { dollars: x } })) } };
  return { turn: { kind: 'need', gift: n.gift, dollars: n.dollars, more: n.more } };
}

/** How many of one gift bring in at least this much. The same rate and prices as the gift calculator. */
export function giftsFor(gift: string, dollars: number, rate: number): number {
  return Math.ceil(Number(((Math.round(dollars * 100) * rate) / 100 / getGift(gift).cost).toFixed(6)));
}

// ── The conversation ──

export function answer(r: Reading, now: Date, o: TalkOptions = {}): Talk {
  switch (r.kind) {
    case 'schedule': return schedule(r.when, r.title, r.also, now, o);
    case 'golive': return { turn: { kind: 'golive', title: r.title, also: r.also } };
    case 'nowlater': return { draft: { title: r.title, days: [] }, turn: { kind: 'ask', want: 'nowlater', say: 'Now, or later?', chips: [{ label: 'Go live now', pick: { golive: true } }, { label: 'Schedule it', pick: { later: true } }] } };
    case 'earned': return r.period ? { turn: { kind: 'earned', period: periodOf(r.period, now, o.locale) } } : askPeriod(r.odd);
    case 'balance': return { turn: { kind: 'balance' } };
    case 'need': return need({ gift: r.gift, dollars: r.dollars, more: r.more });
    case 'worth': return { turn: { kind: 'worth', tally: r.tally } };
    case 'unsure': return { turn: { kind: 'unsure' } };
    case 'no':
      switch (r.why) {
        case 'stop': return no("Okay. Nothing was changed.");
        case 'future': return no("I can't tell what you will make, only what you have made. Try \"How much did I make this week?\"");
        case 'someone': return no('I can only see your own earnings.');
        case 'pershow': return no("I can't look at one show yet. Earnings has what each show made.", { link: { label: 'Open Earnings', href: '/dashboard/earnings' } });
        case 'bygift': return no("I can't split your earnings by gift yet. Your studio shows every gift you've been sent.");
        case 'currency': return no('I can only count in US dollars.');
        case 'booked': return no("I can't change or cancel a show yet. I can book a new one.");
        default: return no(CANT, { examples: true });
      }
  }
}

const again = (t: Talk): Talk => ({ ...t, turn: { ...(t.turn as Extract<Turn, { kind: 'ask' }>), again: true } });
const NEW = /^(?:(?:please|can you|could you|ok|okay|hey|no) )*(?:schedule|book|go live|how much|how many|start (?:a|my) (?:live|show))\b/;

/** Puts what was just said into the show being planned. */
function amend(d: Draft, w: When, title?: string): Draft {
  const out: Draft = { ...d, title: title || d.title };
  const day = !!w.days.length || !!w.loose, time = !!w.time;
  if (w.exact) return { ...out, exact: w.exact };
  // The moment was already worked out: take it apart before changing half of it.
  if ((day || time) && d.exact !== undefined) {
    const at = new Date(d.exact);
    out.exact = undefined; out.tonight = undefined; out.part = undefined;
    out.days = [ymd(at)];
    out.time = { h: at.getHours(), mi: at.getMinutes(), half: '24' };
  }
  if (day) { out.days = w.days; out.loose = w.loose; out.tonight = w.tonight; if (w.tonight) out.part = w.part; }
  if (w.weekly !== undefined) out.weekly = w.weekly;
  if (time) {
    out.time = w.time;
    out.part = w.part ?? (d.exact === undefined ? d.part : undefined);
    // "Make it 9" about an 8 pm show means 9 pm.
    if (!w.time!.half && !w.part && d.exact !== undefined) out.time = { ...w.time!, half: new Date(d.exact).getHours() >= 12 ? 'pm' : 'am' };
  } else if (w.part) out.part = w.part;
  return out;
}

/** Something was said or typed. */
export function hear(t: Talk, text: string, now = new Date(), o: TalkOptions = {}): Talk {
  const { norm } = listen(text);
  if (!norm) return t;
  const stop = /^(?:(?:oh|no|ok|okay|actually) )*(?:never ?mind|cancel(?: it| that)?|stop|forget (?:it|that|about it)|nothing|do not|not now)$/.test(norm);
  if (stop) return no('Okay. Nothing was changed.');
  const turn = t.turn;

  if (turn.kind === 'schedule' || turn.kind === 'golive') {
    if (/^(?:yes|yep|yeah|yup|sure|ok|okay|do it|book it|go|go ahead|perfect|sounds good|confirm)(?: please)?$/.test(norm)) return t; // the button does it, never a word
    if (/^(?:no|nope|wrong|that is wrong|not right)$/.test(norm)) return no('Okay. Nothing was changed. Say it again when you are ready.');
  }
  if (turn.kind === 'schedule' && t.draft && !NEW.test(norm)) {
    const retitle = /^(?:(?:please|no|actually) )*(?:(?:change|make) the (?:title|name)(?: to)?|(?:call|name|title) it|the title is|title is|title)\b/.test(norm);
    if (retitle) {
      const title = readTitle(text.replace(/^\s*(?:please |no,? |actually,? )*(?:change|make) the (?:title|name)(?: to)?/i, ''));
      return title ? next({ ...t.draft, title }, now, o) : t;
    }
    const w = readWhen(norm, now, { locale: o.locale, asked: 'time' });
    if (w.days.length || w.time || w.loose || w.exact || w.problem || w.timeUnclear || w.weekly || w.part) return schedule(w, '', undefined, now, o, amend(t.draft, w));
  }

  if (turn.kind === 'ask') {
    if (turn.want === 'title') {
      const title = NEW.test(norm) && norm.split(' ').length > 2 && read(text, now, o).kind !== 'unsure' ? '' : readTitle(text);
      if (title && t.draft) return next({ ...t.draft, title }, now, o);
    } else if (!NEW.test(norm)) {
      if (turn.want === 'nowlater') {
        if (/\b(?:now|right away|yes|yeah|yep|first|go live)\b/.test(norm)) return tap(t, { golive: true }, now, o);
        const w = readWhen(norm, now, { locale: o.locale });
        if (t.draft && (w.days.length || w.time || w.exact || w.loose || w.part)) return schedule(w, '', undefined, now, o, amend({ ...t.draft, days: [] }, w));
        if (/\b(?:later|schedule|another|no)\b/.test(norm)) return tap(t, { later: true }, now, o);
      }
      if (turn.want === 'gift' && t.need) { const gift = readGift(text); if (gift) return need({ ...t.need, gift }); }
      if (turn.want === 'dollars' && t.need) { const dollars = readDollars(text); if (dollars) return need({ ...t.need, dollars }); }
      if (turn.want === 'period') { const p = readPeriod(text); if (p.period) return answer({ kind: 'earned', period: p.period }, now, o); if (p.odd) return askPeriod(true); }
      if (t.draft && ['day', 'whichday', 'time', 'half', 'midnight'].includes(turn.want)) {
        const nth = /^(?:the )?(1th|2th|first|second|last)(?: 1)?$/.exec(norm);
        if (nth && turn.chips.length === 2) return tap(t, turn.chips[nth[1] === '1th' ? 0 : 1].pick, now, o);
        const w = readWhen(norm, now, { locale: o.locale, asked: turn.want === 'time' || turn.want === 'half' ? 'time' : 'day' });
        const half = /\b(am|pm)\b/.exec(norm)?.[1] ?? (w.part === 'morning' ? 'am' : w.part ? 'pm' : undefined);
        if (turn.want === 'half' && !w.time && half) return tap(t, turn.chips[half === 'am' ? 0 : 1].pick, now, o);
        if (turn.want === 'half' && /\bnoon\b/.test(norm)) return tap(t, turn.chips[0].pick, now, o);
        // One of the days on offer, named by its weekday.
        const wd = w.days.length ? weekdayOf(w.days[0]) : DAYS.findIndex((x) => norm.includes(x));
        const exactDay = w.days.length === 1 && t.draft.days.some((x) => same(x, w.days[0])) && !norm.includes(DAYS[wd]);
        const named = (turn.want === 'whichday' || turn.want === 'midnight') && !exactDay ? turn.chips.filter((c) => c.wd === wd) : [];
        if (named.length === 1) return tap(t, named[0].pick, now, o);
        if (w.days.length || w.time || w.loose || w.exact || w.problem || w.timeUnclear || w.part) {
          const was = turn.want === 'whichday' && w.days.length > 1 ? w.days.filter((x) => t.draft!.days.some((y) => same(x, y))) : [];
          return schedule(was.length === 1 ? { ...w, days: was } : w, '', undefined, now, o, amend(t.draft, was.length === 1 ? { ...w, days: was } : w));
        }
      }
      const fresh = answer(read(text, now, o), now, o);
      return fresh.turn.kind === 'unsure' ? again(t) : fresh;
    }
  }
  return answer(read(text, now, o), now, o);
}

/** A suggestion was tapped. */
export function tap(t: Talk, pick: Pick, now = new Date(), o: TalkOptions = {}): Talk {
  if ('golive' in pick) return { turn: { kind: 'golive', title: t.draft?.title ?? '' } };
  if ('later' in pick) return next({ title: '', days: [], ...t.draft }, now, o);
  if ('gift' in pick) return need({ gift: pick.gift, dollars: t.need?.dollars ?? null, more: t.need?.more });
  if ('dollars' in pick) return need({ gift: t.need?.gift ?? null, dollars: pick.dollars, more: t.need?.more });
  if ('period' in pick) return answer({ kind: 'earned', period: pick.period }, now, o);
  return next({ title: '', days: [], ...t.draft, ...pick.draft }, now, o);
}
