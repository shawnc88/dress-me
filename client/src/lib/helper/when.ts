import { DAYS, MONTHS, blank } from './words';

/** A day on the creator's own calendar. `m` counts from 1. */
export interface Ymd { y: number; m: number; d: number }

/** Which half of the day an hour is in. `24`: the hour is exact. `mid`: midnight. Missing: not said. */
export type Half = 'am' | 'pm' | '24' | 'mid';
export type Part = 'morning' | 'afternoon' | 'evening' | 'night';

export interface When {
  /** None: not said. One: sure. More: they could have meant any of these. */
  days: Ymd[];
  /** "next week", "this weekend": days to choose from, not a day yet. */
  loose?: 'weekend' | 'nextweek' | 'nextmonth';
  tonight?: boolean;
  weekly?: boolean;
  time?: { h: number; mi: number; half?: Half };
  /** "8 or 9", "10 to 8": a time was said, but not one we can be sure of. */
  timeUnclear?: boolean;
  part?: Part;
  /** "in 2 hours": the moment itself. */
  exact?: number;
  /** Something that cannot be done, in a word. */
  problem?: 'noday' | 'pastday' | 'often' | 'many' | 'zone';
  /** The line with everything used here blanked out. */
  rest: string;
}

export const ymd = (d: Date): Ymd => ({ y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() });
export const plus = (a: Ymd, n: number): Ymd => ymd(new Date(a.y, a.m - 1, a.d + n, 12));
export const same = (a: Ymd, b: Ymd) => a.y === b.y && a.m === b.m && a.d === b.d;
export const weekdayOf = (a: Ymd) => new Date(a.y, a.m - 1, a.d, 12).getDay();
const before = (a: Ymd, b: Ymd) => a.y * 10000 + a.m * 100 + a.d < b.y * 10000 + b.m * 100 + b.d;
const real = (a: Ymd) => same(ymd(new Date(a.y, a.m - 1, a.d, 12)), a);
/** The next one of these, today included. */
const coming = (today: Ymd, wd: number) => plus(today, (wd - weekdayOf(today) + 7) % 7);

/** Does this person write the day before the month? */
export function dayFirst(locale?: string): boolean {
  const order = new Intl.DateTimeFormat(locale).formatToParts(new Date(2026, 11, 28)).map((p) => p.type);
  return order.indexOf('day') < order.indexOf('month');
}

const D = DAYS.join('|');
const SHORT: Record<string, number> = { sun: 0, mon: 1, wed: 3, sat: 6 };
const M = MONTHS.join('|');
/** What may come right after a bare hour. Anything else ("8 ways to cook") and it is not a time. */
const AFTER = `(?= (?:on|for|at|in|this|next|every|each|today|tonight|tomorrow|to|or|and|called|titled|named|title|with|about|please|sharp|if|${D}|sun|mon|wed|sat|${M}|\\d{1,2}th|#+)\\b| #|$)`;

export function readWhen(line: string, now: Date, opts: { locale?: string; asked?: 'day' | 'time' } = {}): When {
  const today = ymd(now);
  const out: When = { days: [], rest: line };
  const days: Ymd[] = [];
  const add = (d: Ymd) => { if (!days.some((x) => same(x, d))) days.push(d); };
  let s = line;
  /** Tries a pattern on what is left. When it answers, what it read is used up. */
  const take = (re: RegExp, fn: (m: RegExpExecArray) => boolean | void) => {
    const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
    for (let m = g.exec(s); m; m = g.exec(s)) {
      if (fn(m) === false) continue;
      s = blank(s, m.index, m.index + m[0].length);
    }
  };

  // How long it runs is not something a show is booked with.
  take(/\b(?:an?|half an|\d{1,2}(?: and a half)?) (?:hours|minutes)(?: long)?(?= (?:live|show|class|session|stream|lesson|workshop)\b)|\bfor (?:about )?(?:an?|half an|\d{1,3}) (?:hours|minutes)\b(?! from)/, () => {});
  take(/\b(?:[2-9]|\d\d) (?=(?:live|show|class|stream|session)s?\b)/, () => { out.problem = 'many'; });

  // ── From now ──
  take(/\b(?:in )?(?:(half) an hours|an? (?:(half) )?hours(?: and a (half))?|(?:a )?(\d+(?:\.\d+)?) (?:of )?(?:and a (half) )?(hours|minutes)) (?:from now|time)\b|\bin (?:(half) an hours|an? hours(?: and a (half))?|(?:a )?(\d+(?:\.\d+)?) (?:of )?(?:and a (half) )?(hours|minutes))\b/, (m) => {
    const [half, , hourHalf, n, nHalf, unit, half2, hourHalf2, n2, nHalf2, unit2] = m.slice(1);
    const u = unit ?? unit2, count = n ?? n2;
    const mins = half || half2 ? 30 : count ? (Number(count) + (nHalf || nHalf2 ? 0.5 : 0)) * (u === 'minutes' ? 1 : 60) : 60 + (hourHalf || hourHalf2 ? 30 : 0);
    if (!(mins > 0) || mins > 60 * 24 * 60) return false;
    const five = 5 * 60_000;
    out.exact = Math.ceil((now.getTime() + mins * 60_000) / five) * five;
  });

  // ── Repeats ──
  take(/\b(?:every ?day|daily|each day|every (?:other|2th) \w+|every (?:weekday|night|morning|evening|month)|monthly|twice a week|weekdays)\b/, () => { out.problem = 'often'; });
  take(new RegExp(`\\b(?:every|each) (?=(?:${D}|sun|mon|wed|sat)s?\\b)|\\b(?:every|each) week(?: on)?\\b|\\bonce a week\\b|\\bweekly\\b`), () => { out.weekly = true; });
  take(new RegExp(`\\b(?:on )?(${D})s\\b`), (m) => { out.weekly = true; add(coming(today, DAYS.indexOf(m[1]))); });

  // ── Days ──
  take(/\b(?:the )?day after tomorrow\b/, () => add(plus(today, 2)));
  take(/\b(?:the )?day before yesterday\b|\byesterday\b|\blast (?:night|week|month)\b/, () => { out.problem = 'pastday'; });
  take(new RegExp(`\\blast (?:${D})\\b`), () => { out.problem = 'pastday'; });
  take(new RegExp(`\\b(a|\\d) weeks? (?:from|after) (?:(today|tomorrow)|(?:this )?(${D}))\\b|\\b(${D}) week\\b`), (m) => {
    add(plus(m[2] ? plus(today, m[2] === 'today' ? 0 : 1) : coming(today, DAYS.indexOf(m[3] ?? m[4])), 7 * (Number(m[1]) || 1)));
  });
  // Weeks start on Monday here: "Tuesday next week" is the one after the coming Sunday.
  const nextMonday = plus(today, ((8 - weekdayOf(today)) % 7) || 7);
  take(new RegExp(`\\b(?:on )?(${D}) (?:of )?next week\\b|\\bnext week (?:on )?(${D})\\b`), (m) => {
    add(plus(nextMonday, (DAYS.indexOf(m[1] ?? m[2]) + 6) % 7));
  });
  take(/\b(?:in )?(?:a )?(\d{1,2}|a) (?:of )?(days|day|weeks|week)(?: from (?:now|today))\b|\bin (?:a (?=\d))?(\d{1,2}|a) (?:of )?(days|day|weeks|week)\b/, (m) => {
    const n = (m[1] ?? m[3]) === 'a' ? 1 : Number(m[1] ?? m[3]);
    add(plus(today, n * ((m[2] ?? m[4]).startsWith('week') ? 7 : 1)));
  });

  const exactly: Ymd[] = [];
  const dated = (month: number, day: number, year?: number) => {
    let d: Ymd = { y: year ?? today.y, m: month, d: day };
    if (!year && (before(d, today) || !real(d))) {
      const later = [1, 2, 3, 4].map((n) => ({ ...d, y: today.y + n })).find(real);
      if (!real(d) && !(month === 2 && day === 29)) { out.problem = 'noday'; return; }
      if (later) d = later;
    }
    if (!real(d)) { out.problem = 'noday'; return; }
    if (before(d, today)) { out.problem = 'pastday'; return; }
    add(d); exactly.push(d);
  };
  const DAYNUM = '((?:20|30) \\dth|\\d{1,2}(?:th)?)';
  const num = (x: string) => x.replace('th', '').split(' ').reduce((n, p) => n + Number(p), 0);
  const YEAR = '(?:,? (20\\d\\d))?';
  take(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/, (m) => dated(Number(m[2]), Number(m[3]), Number(m[1])));
  take(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/, (m) => {
    const [a, b] = [Number(m[1]), Number(m[2])];
    const flip = b > 12 ? false : a > 12 ? true : dayFirst(opts.locale);
    const y = m[3] ? Number(m[3].length === 2 ? `20${m[3]}` : m[3]) : undefined;
    if (a > 12 && b > 12) { out.problem = 'noday'; return; }
    dated(flip ? b : a, flip ? a : b, y);
  });
  // The weekday in "Friday December 25th" goes with the date and is checked against it.
  const said: number[] = [];
  const WD = `(?:(${D}|sun|mon|wed|sat) (?:the )?)?`;
  const wdOf = (w?: string) => { if (w) said.push(SHORT[w] ?? DAYS.indexOf(w)); };
  take(new RegExp(`\\b(?:on )?${WD}(${M}|mar) (?:the )?${DAYNUM}(?!:|\\d| ?(?:am|pm)\\b)${YEAR}\\b`), (m) => { wdOf(m[1]); dated(m[2] === 'mar' ? 3 : MONTHS.indexOf(m[2]) + 1, num(m[3]), m[4] ? Number(m[4]) : undefined); });
  take(new RegExp(`\\b(?:on )?${WD}(?:the )?${DAYNUM} (?:of )?(${M}|mar)${YEAR}\\b`), (m) => { wdOf(m[1]); dated(m[3] === 'mar' ? 3 : MONTHS.indexOf(m[3]) + 1, num(m[2]), m[4] ? Number(m[4]) : undefined); });
  take(new RegExp(`(?:\\b(${D}|sun|mon|wed|sat) (?:the )?|\\b(?:on|for) (?:the )?|^(?:the )?|\\bthe )((?:20|30) )?(\\d{1,2})th\\b(?! (?:live|show|time|1|episode|class|session|birthday|anniversary)\\b)`), (m) => {
    wdOf(m[1]);
    const day = Number(m[2] ?? 0) + Number(m[3]);
    if (day < 1 || day > 31) { out.problem = 'noday'; return; }
    for (let i = 0; i < 12; i++) {
      const at = new Date(today.y, today.m - 1 + i, 1, 12);
      const d = { y: at.getFullYear(), m: at.getMonth() + 1, d: day };
      if (real(d) && !before(d, today)) { add(d); return; }
    }
  });
  const HOLIDAY = '(?:on|for|this) (new year\'?s eve|new years? eve|new year\'?s(?: day)?|new years(?: day)?|christmas eve|christmas(?: day)?|valentine\'?s(?: day)?|valentines(?: day)?|halloween)';
  take(new RegExp(`\\b${HOLIDAY}(?= (?:at|from|around|morning|afternoon|evening|night|\\d)\\b|$)`), (m) => {
    const n = m[1];
    const [mo, d] = /year.*eve/.test(n) ? [12, 31] : /year/.test(n) ? [1, 1] : /christmas eve/.test(n) ? [12, 24] : /christmas/.test(n) ? [12, 25] : /valentine/.test(n) ? [2, 14] : [10, 31];
    dated(mo, d);
  });

  const part = (p: string) => { out.part = p as Part; };
  take(/\btonight\b/, () => { add(today); out.tonight = true; out.part = 'night'; });
  take(/\bthis (morning|afternoon|evening)\b/, (m) => { add(today); part(m[1]); });
  take(/\btoday\b/, () => add(today));
  take(/\btomorrow\b/, () => add(plus(today, 1)));
  take(new RegExp(`\\b(next|this|this coming|coming)? ?\\b(${D})\\b`), (m) => {
    const wd = DAYS.indexOf(m[2]);
    const first = coming(today, wd), isToday = same(first, today);
    if (m[1] === 'next') { if (!isToday) add(first); add(plus(first, 7)); return; }
    add(first);
    // "Friday" on a Friday. Today, or a week from now?
    if (isToday && m[1] !== 'this' && !out.weekly) add(plus(first, 7));
  });
  take(new RegExp(`\\b(on|for|this|next|coming) (sun|sat|wed|mon)\\b|\\b(sun|sat|wed|mon)\\b(?= (?:at )?\\d)|^(sun|sat|wed|mon)$`), (m) => {
    const first = coming(today, SHORT[m[2] ?? m[3] ?? m[4]]);
    if (m[1] === 'next' && !same(first, today)) { add(first); add(plus(first, 7)); } else { add(first); }
  });
  take(/\b(?:this|the|on the|over the)? ?weekend\b/, () => { if (!days.length) out.loose = 'weekend'; });
  take(/\bnext week\b/, () => { if (!days.length) out.loose = 'nextweek'; });
  take(/\bnext month\b/, () => { if (!days.length) out.loose = 'nextmonth'; });

  // "Every Sunday starting January 3": the date is one of those Sundays, so it is the day.
  if (exactly.length === 1 && days.length > 1 && days.every((d) => weekdayOf(d) === weekdayOf(exactly[0]))) days.splice(0, days.length, exactly[0]);
  // "Friday December 24th" when the 24th is a Thursday: which one is wrong?
  if (said.length && days.length === 1 && !said.includes(weekdayOf(days[0]))) add(coming(today, said[0]));

  // ── Part of the day ──
  take(/\b(?:in the |at )?(morning|afternoon|evening|night)\b/, (m) => {
    if (out.part && out.part !== m[1] && !(out.tonight && m[1] === 'night')) return false;
    part(m[1]);
  });

  // ── Another place's clock ──
  const zone = /\b((?:am|pm|oclock|\d{1,2}(?::\d\d)?) (?:in )?)(eastern|pacific|central|mountain|e[sd]?t|p[sd]?t|c[sd]?t|m[sd]t|gmt|utc|bst|cet|london|uk|new york|la|chicago)(?: standard| daylight)?(?: time)?\b/.exec(s);
  if (zone) {
    if (!ownZone(zone[2], now)) out.problem = 'zone';
    s = blank(s, zone.index + zone[1].length, zone.index + zone[0].length);
  }

  // ── Times ──
  const times: { h: number; mi: number; half?: Half; at: number }[] = [];
  const HALF = '(?: ?(am|pm)\\b)?(?: (?:oclock|o clock)\\b)?(?: (am|pm)\\b)?';
  const put = (at: number, h: number, mi: number, half?: string, exact24 = false) => {
    if (h > 23 || mi > 59) return false;
    const day = h > 12 || h === 0 || exact24;
    times.push({ h, mi, half: day && !(half && h <= 12 && h > 0) ? '24' : (half as Half | undefined), at });
  };
  const LEAD = '(?:\\b(?:at|around|about|by|from|starting(?: at)?|start(?: at)?|for|make it|say|to) )?';
  take(/\b(?:at )?(?:12 )?(?:midnight)\b/, (m) => { times.push({ h: 0, mi: 0, half: 'mid', at: m.index }); });
  take(/\b(?:at )?(?:12 )?noon\b/, (m) => { times.push({ h: 12, mi: 0, half: 'pm', at: m.index }); });
  // "half past seven", "half seven", "quarter to 8", "20 past 7"
  take(new RegExp(`${LEAD}\\b(half)(?: past| after)? (\\d{1,2})${HALF}\\b(?! (?:hours|minutes))`), (m) => put(m.index, Number(m[2]), 30, m[3] ?? m[4]));
  take(new RegExp(`${LEAD}\\b(?:an? )?(quarter|5|10|15|20(?: 5)?|25)( minutes)? (past|after|to|of|before) (\\d{1,2})(?!:)${HALF}\\b`), (m) => {
    const mins = m[1] === 'quarter' ? 15 : num(m[1]);
    const h = Number(m[4]), half = m[5] ?? m[6];
    if (m[3] === 'past' || m[3] === 'after') return put(m.index, h, mins, half);
    if (/\bfrom /.test(m[0]) && m[1] !== 'quarter') return false;
    if (m[3] === 'to' && (mins === 5 || mins === 10) && !m[2]) { out.timeUnclear = true; return; } // ten to eight, or 10 until 8?
    // Quarter to one in the afternoon is still the afternoon; quarter to twelve at night is before midnight.
    const was = h === 1 ? 12 : h - 1;
    return put(m.index, was, 60 - mins, h === 12 && half ? (half === 'pm' ? 'am' : 'pm') : half);
  });
  // A range: only the start matters. The end lends its am or pm.
  take(new RegExp(`\\b(?:from |at )?(\\d{1,2})(?::(\\d\\d))?(?: ?(am|pm))? to (\\d{1,2})(?::(\\d\\d))?(?: ?(am|pm)\\b|${AFTER})`), (m) => {
    const [h, e] = [Number(m[1]), Number(m[4])];
    if (h > 23 || e > 24 || (m[2] && Number(m[2]) > 59)) return false;
    let half = m[3];
    if (!half && m[6] && h <= 12) half = h % 12 < e % 12 ? m[6] : m[6] === 'pm' ? 'am' : 'pm';
    return put(m.index, h, Number(m[2] ?? 0), half);
  });
  take(new RegExp(`${LEAD}\\b(\\d{1,2}):(\\d\\d)${HALF}`), (m) => put(m.index, Number(m[1]), Number(m[2]), m[3] ?? m[4], m[1].length === 2 && m[1][0] === '0'));
  take(new RegExp(`${LEAD}\\b(\\d{1,2}) (?:(\\d{2})|(?:oh|o) (\\d)|(20|30|40|50) (\\d)) ?(am|pm)\\b`), (m) =>
    put(m.index, Number(m[1]), m[3] ? Number(m[3]) : m[4] ? Number(m[4]) + Number(m[5]) : Number(m[2]), m[6]));
  take(new RegExp(`${LEAD}\\b(\\d{1,2})(\\d\\d) ?(am|pm|hours)\\b`), (m) => put(m.index, Number(m[1]), Number(m[2]), m[3] === 'hours' ? undefined : m[3], m[3] === 'hours'));
  take(new RegExp(`${LEAD}\\b(\\d{1,2})(?: ?(am|pm)\\b| (?:oclock|o clock)\\b(?: (am|pm)\\b)?)`), (m) => put(m.index, Number(m[1]), 0, m[2] ?? m[3]));
  take(/\bat ([01]\d|2[0-3])([0-5]\d)\b(?! \S*(?:people|dollars))/, (m) => put(m.index, Number(m[1]), Number(m[2]), undefined, true));
  // A bare number is a time only next to a word that makes it one.
  const bare = (m: RegExpExecArray, a: string, b?: string, c?: string, d?: string, e?: string) =>
    put(m.index, Number(a), b ? Number(b) : c ? Number(c) : d ? Number(d) + Number(e) : 0);
  const HM = '(\\d{1,2})(?: (\\d{2})| (?:oh|o) (\\d)| (20|30|40|50) (\\d))?';
  take(new RegExp(`\\b(?:at|around|about|by|from|starting(?: at)?|for|to) ${HM}(?:ish)?${AFTER}`), (m) => bare(m, m[1], m[2], m[3], m[4], m[5]));
  take(new RegExp(`# ${HM}${AFTER}`), (m) => bare(m, m[1], m[2], m[3], m[4], m[5]));
  take(new RegExp(`\\b${HM}(?= #)`), (m) => (days.length || out.part ? bare(m, m[1], m[2], m[3], m[4], m[5]) : false));
  if (opts.asked === 'time') take(new RegExp(`(?:^|\\b(?:at|say|maybe|it|like|or) )${HM}(?= please$| ish$|$)`), (m) => bare(m, m[1], m[2], m[3], m[4], m[5]));
  take(/\bor (?:maybe )?(\d{1,2})\b(?=$| #)/, (m) => (times.length ? put(m.index, Number(m[1]), 0) : false));

  if (times.length > 1) {
    times.sort((a, b) => a.at - b.at);
    const [a, b] = times;
    // Said twice ("8, 8 pm") is one time. Said two ways is a question.
    if (times.length === 2 && a.h % 12 === b.h % 12 && a.mi === b.mi) times.splice(0, 2, a.half ? a : b);
    else { out.timeUnclear = true; times.length = 0; }
  }
  if (times.length) out.time = { h: times[0].h, mi: times[0].mi, half: times[0].half };
  if (days.length > 6) days.length = 6;
  out.days = days;
  out.rest = s;
  return out;
}

/** Is this clock the creator's own? */
export function ownZone(said: string, now: Date): boolean {
  const name = (style: 'long' | 'short') => new Intl.DateTimeFormat('en-US', { timeZoneName: style }).formatToParts(now).find((p) => p.type === 'timeZoneName')?.value.toLowerCase() ?? '';
  const long = name('long'), short = name('short');
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone.toLowerCase().replace(/_/g, ' ');
  if (/^(eastern|pacific|central|mountain)$/.test(said)) return long.startsWith(said) && !!short.match(/^[ecmp][sd]t$/);
  if (/^[ecmp][sd]?t$/.test(said)) return /^[ecmp][sd]t$/.test(short) && short[0] === said[0];
  if (said === 'uk' || said === 'london' || said === 'bst') return zone.endsWith('/london');
  if (said === 'gmt' || said === 'utc') return now.getTimezoneOffset() === 0;
  if (said === 'la') return zone.endsWith('/los angeles');
  return zone.endsWith(`/${said}`);
}

/** The moment a clock shows this, or why there is none. Clocks changing: `gap` never happens, `twice` happens two times. */
export function moment(day: Ymd, h: number, mi: number): { at: number; twice: boolean } | 'gap' {
  const d = new Date(day.y, day.m - 1, day.d, h, mi);
  if (d.getHours() !== h || d.getMinutes() !== mi) return 'gap';
  const later = new Date(d.getTime() + 3_600_000);
  return { at: d.getTime(), twice: later.getHours() === h && later.getDate() === d.getDate() };
}
