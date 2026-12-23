import { GIFTS_BY_COST, getGift } from '../liveEffects/catalog';
import { formatShow } from '../shows';
import type { Tally } from '../studio/calc';
import { DAYS, MONTHS, listen } from './words';
import { MAX_TITLE, read, readDollars, readGift, readPeriod, readTitle, type PeriodRef, type Reading } from './read';
import { before, moment, plus, readWhen, same, weekdayOf, weekdaysIn, ymd, type Half, type Part, type When, type Ymd } from './when';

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
  month?: number;
  tonight?: boolean;
  weekly?: boolean;
  time?: { h: number; mi: number; half?: Half };
  part?: Part;
  exact?: number;
  notDay?: When['notDay'];
  /** They also asked for something this helper does not do. */
  also?: boolean;
  twice?: boolean;
}

export type Want = 'day' | 'whichday' | 'time' | 'half' | 'midnight' | 'title' | 'nowlater' | 'gift' | 'dollars' | 'period';

export type Pick =
  | { draft: Partial<Draft> }
  | { golive: true } | { later: true }
  | { gift: string } | { dollars: number } | { period: PeriodRef };
export interface Chip { label: string; pick: Pick; /** The weekday it stands for, so it can be said instead of tapped. */ wd?: number; half?: 'am' | 'pm' }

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
/** The night that starts on this day. */
const nightOf = (d: Ymd, now: Date, locale?: string) => (same(d, ymd(now)) ? 'Tonight' : `${cap(dayWord(d, now, locale))} night`);
/** Hours the way they were said: "8" or "8:30". */
const hourWord = (t: { h: number; mi: number }) => `${t.h}${t.mi ? `:${pad(t.mi)}` : ''}`;
const clock = (t: { h: number; mi: number }, locale?: string) => formatShow(new Date(2026, 0, 5, t.h, t.mi).toISOString(), new Date(), locale).time;
const to24 = (h: number, half: 'am' | 'pm') => (h % 12) + (half === 'pm' ? 12 : 0);

// ── Working out what is still missing ──

function fromWhen(w: When, title: string, also?: boolean): Draft {
  const { days, loose, month, tonight, weekly, time, part, exact, notDay } = w;
  return { title, days, loose, month, tonight, weekly, time, part, exact, notDay, also };
}

const ask = (draft: Draft, want: Want, say: string, chips: Chip[] = []): Talk => ({ draft, turn: { kind: 'ask', want, say, chips } });

function askDay(draft: Draft, now: Date, o: TalkOptions, say: string): Talk {
  const today = ymd(now);
  const t = draft.time;
  // Today only when there is still a time left today that it could mean.
  const hours = !t ? [] : !t.half ? [t.h, t.h + 12] : t.half === 'pm' ? [to24(t.h, 'pm')] : t.half === 'am' ? [to24(t.h, 'am')] : t.half === '24' ? [t.h] : [24];
  const late = !t ? now.getHours() >= 23 : !hours.some((h) => new Date(today.y, today.m - 1, today.d, h, t.mi).getTime() >= now.getTime() + LEAD_MIN * MIN);
  const chips = [0, 1, 2, 3, 4, 5, 6].slice(late ? 1 : 0).map((n) => plus(today, n)).filter((d) => !draft.notDay?.(d)).slice(0, 4).map((d) => {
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
      if (d.loose === 'weekend' || d.loose === 'nextweekend') {
        const wd = weekdayOf(today);
        let saturday = plus(today, (6 - wd + 7) % 7);
        if (d.loose === 'nextweekend') {
          // Said during the week, "next weekend" may be this one or the one after.
          if (wd % 6) return ask(d, 'whichday', 'Which day?', [0, 1, 7, 8].map((n) => plus(saturday, n)).map((x) => ({ label: dayWord(x, now, o.locale, true), wd: weekdayOf(x), pick: { draft: { days: [x], loose: undefined } } })));
          if (wd === 6) saturday = plus(today, 7);
        } else if (wd === 0) return next({ ...d, loose: undefined, days: [today] }, now, o);
        return ask(d, 'whichday', 'Saturday or Sunday?', [saturday, plus(saturday, 1)].map((x) => ({ label: dayWord(x, now, o.locale, true), wd: weekdayOf(x), pick: { draft: { days: [x], loose: undefined } } })));
      }
      if (d.loose === 'nextweek') {
        const monday = plus(today, ((8 - weekdayOf(today)) % 7) || 7);
        return ask(d, 'whichday', 'Which day next week?', [0, 1, 2, 3, 4, 5, 6].map((n) => plus(monday, n)).map((x) => ({ label: fmt(x, { weekday: 'short', month: 'short', day: 'numeric' }, o.locale), wd: weekdayOf(x), pick: { draft: { days: [x], loose: undefined } } })));
      }
      const say = (x: Intl.DateTimeFormatOptions) => fmt({ y: today.y, m: d.month!, d: 9 }, x, o.locale);
      return ask(d, 'day', `Which day in ${say({ month: 'long' })}? You can say "${say({ month: 'long', day: 'numeric' })}".`);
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
        const choice = (x: 'am' | 'pm', label: string): Chip => ({ label, half: x, pick: { draft: { time: { h, mi, half: h === 12 && x === 'am' ? 'mid' : x } } } });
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
            return { label: nightOf(start, now, o.locale), wd: weekdayOf(start), pick: { draft: { exact: m === 'gap' ? of(end, 1) : m.at } } };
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
  if (w.dayUnclear) return askDay(d, now, o, "I'm not sure which day you mean. Which day?");
  if (w.problem === 'often') return askDay({ ...d, weekly: undefined }, now, o, 'I can book one show, or the same show every week. Which day should it be?');
  if (w.problem === 'many') return askDay(d, now, o, 'I can book one show at a time. Which day is the first?');
  if (w.problem === 'zone') return ask({ ...d, time: undefined, part: undefined }, 'time', "I book in your own time. What time is that where you are?");
  if (w.problem === 'noday') return askDay({ ...d, days: [] }, now, o, "That day isn't on the calendar. Which day?");
  if (w.problem === 'pastday') return askDay({ ...d, days: [] }, now, o, 'That day has already gone. Which day instead?');
  if (w.timeUnclear && (d.days.length === 1 || d.exact)) return ask({ ...d, time: undefined }, 'time', "I'm not sure of the time. When does it start?");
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
      const gap = (weekdayOf(today) - p.weekday! + 7) % 7 || (p.last ? 7 : 0);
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
        case 'members': return no('I can only add up gifts so far, not memberships or anything else.');
        case 'booked': return no("I can't change or cancel a show yet. I can book a new one.");
        default: return no(CANT, { examples: true });
      }
  }
}

const inLoose = (d: Ymd, loose: NonNullable<When['loose']>, now: Date, month?: number) => {
  if (loose === 'month') return d.m === month;
  const monday = plus(ymd(now), ((8 - weekdayOf(ymd(now))) % 7) || 7);
  return loose === 'nextweek' ? !before(d, monday) && before(d, plus(monday, 7)) : before(d, monday) && weekdayOf(d) % 6 === 0;
};
const again = (t: Talk): Talk => ({ ...t, turn: { ...(t.turn as Extract<Turn, { kind: 'ask' }>), again: true } });
const NEW = /^(?:(?:please|can you|could you|ok|okay|hey|no) )*(?:schedule|book|go live|how much|how many|start (?:a|my) (?:live|show))\b/;

/** Puts what was just said into a show that still has a question open. */
function amend(d: Draft, w: When): Draft {
  const out: Draft = { ...d };
  if (w.weekly !== undefined) out.weekly = w.weekly;
  if (w.exact) return { ...out, exact: w.exact };
  if (w.days.length || w.loose) { out.days = w.days; out.loose = w.loose; out.month = w.month; out.tonight = w.tonight; if (w.tonight) out.part = w.part; }
  else if (w.notDay) { out.days = d.days.filter((x) => !w.notDay!(x)); out.notDay = w.notDay; out.loose = undefined; }
  if (w.time) { out.time = w.time; out.part = w.part ?? d.part; } else if (w.part) out.part = w.part;
  else if (w.notTime) out.time = undefined;
  return out;
}

/** The same clock time in the part of the day they named, if it has one. */
function fit(h: number, part: Part | 'am' | 'pm'): number | null {
  const am = h % 12, pm = am + 12;
  switch (part) {
    case 'am': return am;
    case 'pm': return pm;
    case 'morning': return am >= 5 ? am : null;
    case 'afternoon': return pm <= 17 ? pm : null;
    case 'evening': return pm >= 17 ? pm : null;
    case 'night': return h < 5 ? h : pm >= 18 ? pm : null;
  }
}
/** "am", "no, pm": which half of the day, and nothing else. */
const bareHalf = (w: When) => /^(?:(?:no|make it|actually|in the|it is|at|i mean|i meant|i said|the|but|sorry|wait|oh) )*(am|pm)$/.exec(w.rest.replace(/#+/g, ' ').replace(/\s+/g, ' ').trim())?.[1] as 'am' | 'pm' | undefined;

/**
 * Changes a show whose moment is already worked out. The new words are about
 * that show, so "make it 1" on an 11 AM show is 1 PM, and a show that starts
 * after midnight still belongs to the evening before.
 */
function change(d: Draft, w: When, now: Date, o: TalkOptions): Talk {
  const at = new Date(d.exact!);
  const h = at.getHours(), mi = at.getMinutes();
  const nightish = h < 5 && (!!d.tonight || d.part === 'night' || d.time?.half === 'mid');
  const anchor = nightish ? plus(ymd(at), -1) : ymd(at);
  const out: Draft = { ...d, exact: undefined, tonight: undefined, loose: undefined, month: undefined, days: [anchor], part: nightish ? 'night' : undefined, time: { h, mi, half: nightish ? (h || mi ? 'am' : 'mid') : '24' } };
  if (w.weekly !== undefined) out.weekly = w.weekly;
  if (w.exact) return schedule(w, '', undefined, now, o, { ...out, exact: w.exact, part: undefined });
  const newDay = !!w.days.length || !!w.loose;
  if (newDay) Object.assign(out, { days: w.days, loose: w.loose, month: w.month });
  else if (w.notDay?.(anchor)) Object.assign(out, { days: [], notDay: w.notDay });
  const half = bareHalf(w);

  if (w.time) {
    out.time = w.time;
    out.part = w.part;
    if (w.tonight) out.tonight = true;
    const small = w.time.half === 'am' && w.time.h % 12 < 5;
    if (small && nightish && !w.part) out.part = 'night';
    const day = out.days.length === 1 && !w.problem ? out.days[0] : null;
    if (day && !w.part && (!w.time.half || (small && h >= 17 && !newDay))) {
      // Both moments it could be. After an evening show, 1 AM is the night after it.
      const evening = nightish || h >= 17;
      const of = (x: 'am' | 'pm') => {
        const hh = to24(w.time!.h, x), on = x === 'am' && hh < 5 && evening ? plus(day, 1) : day;
        const m = moment(on, hh, w.time!.mi);
        const t = m === 'gap' ? new Date(on.y, on.m - 1, on.d, hh, w.time!.mi).getTime() : m.at;
        return { x, on, t, late: !same(on, day) };
      };
      const [am, pm] = [of('am'), of('pm')];
      const put = (c: typeof am): Partial<Draft> => ({ exact: undefined, days: [day], tonight: undefined, part: c.late ? 'night' : undefined, time: { h: w.time!.h, mi: w.time!.mi, half: c.late && w.time!.h === 12 && !w.time!.mi ? 'mid' : c.x } });
      if (!w.time.half) {
        const base = new Date(day.y, day.m - 1, day.d + (nightish ? 1 : 0), h, mi).getTime();
        const near = [am, pm].filter((c) => c.t >= now.getTime() + LEAD_MIN * MIN).sort((a, b) => Math.abs(a.t - base) - Math.abs(b.t - base))[0];
        const reach = near && (near.x === 'am' && near.late && !nightish || w.time.h === 12 ? 2 : 4) * 60 * MIN;
        if (near && Math.abs(near.t - base) <= reach) return next({ ...out, ...put(near) }, now, o);
        const word = (c: typeof am) => `${w.time!.h === 12 && !w.time!.mi ? (c.x === 'pm' ? '12 noon' : '12 midnight') : clock({ h: to24(w.time!.h, c.x), mi: w.time!.mi }, o.locale)}${c.late ? ' later that night' : ''}`;
        const chips = [am, pm].sort((a, b) => a.t - b.t).map((c): Chip => ({ label: word(c), half: c.x, pick: { draft: put(c) } }));
        return ask(out, 'half', `${chips[0].label}, or ${chips[1].label}?`, chips);
      }
      const nights = [plus(day, -1), day].filter((start) => new Date(start.y, start.m - 1, start.d + 1, to24(w.time!.h, 'am'), w.time!.mi).getTime() >= now.getTime() + LEAD_MIN * MIN);
      if (nights.length > 1) {
        return ask(out, 'midnight', `${clock({ h: to24(w.time.h, 'am'), mi: w.time.mi }, o.locale)} after which night?`, nights.map((start) => ({ label: nightOf(start, now, o.locale), wd: weekdayOf(start), pick: { draft: { days: [start], part: 'night' } } })));
      }
      out.part = 'night';
    }
  } else if (w.part || half) {
    const to = fit(h, w.part ?? half!);
    if (w.part && to === null) Object.assign(out, { time: undefined, part: w.part, tonight: w.tonight });
    else if (to !== h) Object.assign(out, { time: to === 0 && !mi ? { h: 12, mi, half: 'am' } : { h: to, mi, half: '24' }, part: undefined });
  } else if (w.notTime || w.timeUnclear) Object.assign(out, { time: undefined, part: undefined });
  return schedule(w, '', undefined, now, o, out);
}

const SOFT = "(?:(?:no|wait|actually|sorry|oh|please|ok|okay|hold on|hang on|um|uh|hmm|can you|could you|and|but|maybe|let us) )*";
const SHIFT = new RegExp(`^${SOFT}(?:(?:make|move|push|put|do|start|change|have) (?:it|that)(?: to)? )?(?:by |for )?(?:(half) an|(?:a )?(\\d{1,3})(?: of)?|an?|the) (hours|minutes|days?|weeks?)( and a half)? (later|earlier|sooner|after|before)$`);
const NEXT_DAY = new RegExp(`^${SOFT}(?:(?:make|move|push|put|do|change) (?:it|that)(?: to)? )?(?:on )?the (?:(?:next|following) (day|week)|(day|week) after)(?: instead)?$`);
/** "An hour later", "the next day": the same show, moved by that much. Null when nothing like it was said. */
function shift(d: Draft, norm: string, now: Date, o: TalkOptions): Talk | null {
  const m = SHIFT.exec(norm), n = m ? null : NEXT_DAY.exec(norm);
  if (!m && !n) return null;
  const at = new Date(d.exact!);
  const unit = m ? m[3] : n![1] ?? n![2];
  const way = m && /^(?:earlier|sooner|before)$/.test(m[5]) ? -1 : 1;
  const count = (m?.[1] ? 0.5 : Number(m?.[2] ?? 1) + (m?.[4] ? 0.5 : 0)) * way;
  if (/^(?:day|week)/.test(unit)) {
    const nightish = at.getHours() < 5 && (!!d.tonight || d.part === 'night' || d.time?.half === 'mid');
    const to = plus(nightish ? plus(ymd(at), -1) : ymd(at), Math.round(count * (unit.startsWith('week') ? 7 : 1)));
    if (before(to, ymd(now))) return askDay(d, now, o, 'That day has already gone. Which day instead?');
    return change(d, { days: [to], rest: '' }, now, o);
  }
  const moved = new Date(d.exact! + count * (unit === 'minutes' ? 1 : 60) * MIN);
  const late = moved.getHours() < 5 && (at.getHours() >= 17 || d.part === 'night' || !!d.tonight || d.time?.half === 'mid');
  return next({ ...d, exact: moved.getTime(), days: [ymd(moved)], tonight: undefined, part: late ? 'night' : undefined, time: { h: moved.getHours(), mi: moved.getMinutes(), half: '24' } }, now, o);
}

const said = (w: When) => !!(w.days.length || w.time || w.loose || w.exact || w.problem || w.timeUnclear || w.dayUnclear || w.notDay || w.notTime || w.weekly !== undefined || w.part || bareHalf(w));
const FIX = /\b(?:(?:make|change|move|switch|push|put|do) (?:it|that|the (?:time|day|date))|(?:change|switch|move) to|i (?:mean|meant|said)|instead|not)\b|^(?:no|wait|actually|sorry|oh)\b/;
/**
 * Asked for a name, they said "make it 9". Is it the name, or a change to the
 * day or time just before it? `maybe`: it starts like a change, but not all of it is one.
 */
function changesInstead(text: string, norm: string, w: When, d: Draft): 'yes' | 'maybe' | 'no' {
  if (!said(w) || /["“”]/.test(text) || /\b(?:call|name|title|called|titled|named)\b/.test(norm)) return 'no';
  const fix = FIX.test(norm);
  const left = w.rest.replace(/#+/g, ' ').replace(new RegExp(FIX.source, 'g'), ' ')
    .replace(/\b(?:no|wait|actually|sorry|oh|please|ok|okay|and|but|on|at|for|the|to|in|it|can|could|you|maybe|make|change|move|said|mean|meant|am|pm|should|be|is|a|time|day)\b/g, ' ').trim();
  if (fix) return left ? (/^(?:(?:no|wait|actually|sorry|oh|please|ok|okay|can you|could you) )*(?:(?:make|change|move|switch|push|put) (?:it|that|to|the)|i (?:mean|meant|said))\b/.test(norm) ? 'maybe' : 'no') : 'yes';
  if (left) return 'no';
  // Nothing but a day or a clear time: a change if it is a different one, else a name such as "Friday".
  const at = new Date(d.exact!);
  if (w.weekly !== undefined || w.exact || bareHalf(w)) return 'yes';
  if (w.time) return w.time.half || w.days.length ? 'yes' : 'no';
  return w.days.length && !w.part && !w.days.some((x) => same(x, ymd(at))) ? 'yes' : 'no';
}

/** "The first one", "the 1st", "the later one": which of the answers on offer. `again`: it could be two of them. */
function which(chips: Chip[], text: string, norm: string): Chip | 'again' | null {
  const m = /^(?:(?:no|on|um|the|maybe) )*(?:(\d{1,2})th|(last|later|latter|earlier|sooner|former))( 1)?$/.exec(norm);
  if (!m) return null;
  if (m[2]) return /^(?:last|lat)/.test(m[2]) ? chips[chips.length - 1] : chips[0];
  const n = Number(m[1]);
  const dated = m[3] ? [] : chips.filter((c) => 'draft' in c.pick && c.pick.draft.days?.[0]?.d === n);
  const placed = chips[n - 1];
  if (/\d/.test(text)) return dated.length === 1 ? dated[0] : m[3] && placed ? placed : placed ? 'again' : null; // "the 1st" is a date
  if (dated.length && placed && dated[0] !== placed) return 'again';
  return dated[0] ?? placed ?? null;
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
    const moved = shift(t.draft, norm, now, o);
    if (moved) return moved;
    const w = readWhen(norm, now, { locale: o.locale, asked: 'time' });
    if (said(w)) return change(t.draft, w, now, o);
    // About the day or the time, but not clear: ask, and keep the show.
    if (/^(?:\S+ ){0,6}(?:time|hours|minutes|later|earlier|sooner)\b/.test(norm) && !/\bhow\b/.test(norm)) return change(t.draft, { ...w, timeUnclear: true }, now, o);
    if (/^(?:\S+ ){0,5}(?:day|date|week|month)\b/.test(norm) && !/\bhow\b/.test(norm)) return change(t.draft, { ...w, dayUnclear: true }, now, o);
  }

  if (turn.kind === 'ask') {
    if (turn.want === 'title') {
      if (t.draft?.exact !== undefined && !NEW.test(norm)) {
        const moved = shift(t.draft, norm, now, o);
        if (moved) return moved;
        const w = readWhen(norm, now, { locale: o.locale, asked: 'time' });
        const it = changesInstead(text, norm, w, t.draft);
        if (it === 'yes') return change(t.draft, w, now, o);
        if (it === 'maybe') return again(t);
      }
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
        const one = turn.want === 'whichday' || turn.want === 'midnight' ? which(turn.chips, text, norm) : null;
        if (one === 'again') return again(t);
        if (one) return tap(t, one.pick, now, o);
        let w = readWhen(norm, now, { locale: o.locale, asked: turn.want === 'time' || turn.want === 'half' ? 'time' : 'day' });
        // Asked about January, "the 9th" and "Friday" are in January.
        if (turn.want === 'day' && t.draft.loose === 'month' && (w.days.length || /^\d{1,2}$/.test(norm)) && !(w.days.length && w.days.every((x) => x.m === t.draft!.month)) && !/\b(?:today|tonight|tomorrow)\b/.test(norm)) {
          const within = readWhen(`${norm}${/^\d+$/.test(norm) ? 'th' : ''} in ${MONTHS[t.draft.month! - 1]}`, now, { locale: o.locale });
          if (within.days.length) w = within;
        }
        const half = /\b(am|pm)\b/.exec(norm)?.[1] ?? (w.part === 'morning' ? 'am' : w.part ? 'pm' : /\bnoon\b/.test(norm) ? 'pm' : /\bmidnight\b/.test(norm) ? 'am' : undefined);
        const byHalf = turn.want === 'half' && (!w.time || /\b(?:noon|midnight)\b/.test(norm)) && !w.days.length ? turn.chips.find((c) => c.half === half) : undefined;
        if (byHalf) return tap(t, byHalf.pick, now, o);
        // Some of the days on offer, named by weekday, or by which they are not.
        const dayOf = (c: Chip) => ('draft' in c.pick ? c.pick.draft.days?.[0] : undefined);
        const wd = w.days.length ? weekdayOf(w.days[0]) : DAYS.findIndex((x) => norm.includes(x) && !w.notDay);
        const pickable = turn.want === 'whichday' || turn.want === 'midnight';
        const byDate = turn.chips.filter((c) => { const x = dayOf(c); return x && w.days.length === 1 && same(x, w.days[0]); });
        const sure = byDate.length === 1 && (!norm.includes(DAYS[wd]) || /\b(?:this|\d{1,2}th)\b/.test(norm));
        const left = !pickable ? [] : sure ? byDate
          : w.notDay && !w.days.length ? turn.chips.filter((c) => { const x = dayOf(c); return x && !w.notDay!(x); })
            : w.loose && w.loose !== 'nextweekend' ? turn.chips.filter((c) => { const x = dayOf(c); return x && inLoose(x, w.loose!, now, w.month); })
              : turn.chips.filter((c) => c.wd === wd);
        if (left.length === 1 && !w.time) return tap(t, left[0].pick, now, o);
        if (left.length > 1 && !w.time) {
          if (left.length === turn.chips.length) return again(t);
          return next({ ...t.draft, loose: undefined, days: left.map((c) => dayOf(c)!) }, now, o);
        }
        if (said(w)) return schedule(w, '', undefined, now, o, amend(t.draft, w));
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
