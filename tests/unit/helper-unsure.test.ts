import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { START, hear, type Talk } from '../../client/src/lib/helper/talk';

// Phrases a second reader of this code found answered with the wrong day,
// time, title or stretch of money. Each is either read right or asked about.
const was = process.env.TZ;
beforeAll(() => { process.env.TZ = 'America/New_York'; });
afterAll(() => { process.env.TZ = was; });

/** Wednesday, December 23, 2026, 2:10 in the afternoon in New York. */
const WED = new Date(2026, 11, 23, 14, 10);
const two = (n: number) => String(n).padStart(2, '0');
const at = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`; };
const talk = (line: string, now = WED) => line.split(' >> ').reduce<Talk>((t, l) => hear(t, l, now, { locale: 'en-US', name: 'Mia' }), START);
const got = (line: string, now?: Date) => {
  const t = talk(line, now), x = t.turn;
  switch (x.kind) {
    case 'schedule': return `${at(x.at)}${x.weekly ? ' weekly' : ''} | ${x.title}`;
    case 'ask': return x.want === 'title' ? `ask title ${at(t.draft!.exact!)}` : x.want === 'whichday' || x.want === 'half' || x.want === 'midnight' ? `ask ${x.want}: ${x.chips.map((c) => c.label).join(' / ')}` : `ask ${x.want}`;
    case 'earned': return `earned ${x.period.label}`;
    case 'no': return `no: ${x.say}`;
    default: return x.kind;
  }
};
const check = (rows: [string, string][]) => it.each(rows)('%s', (line, want) => expect(got(line)).toBe(want));

describe('words that move the day', () => {
  const day = (rows: [string, string][]) => check(rows.map(([d, want]) => [`schedule a live ${d} at 8 pm called tea`, want]));
  day([
    ['the friday after next', 'ask day'], ['the monday after next', 'ask day'], ['the friday after christmas', 'ask day'], ['the saturday after new years', 'ask day'], ['the friday before new years', 'ask day'],
    ['saturday following christmas', 'ask day'], ['two days after tomorrow', 'ask day'], ['the week of january 4', 'ask day'], ['in two weeks on friday', 'ask day'], ['two fridays from now', 'ask day'], ['on the third friday', 'ask day'],
    ['the friday before last', 'ask day'],
    ['first monday in january', '2027-01-04 20:00 | Tea'], ['the last friday of january', '2027-01-29 20:00 | Tea'], ['the third saturday in january', '2027-01-16 20:00 | Tea'], ['the first friday of next month', '2027-01-01 20:00 | Tea'],
    ['the 28th of next month', '2027-01-28 20:00 | Tea'], ['the 25th in january', '2027-01-25 20:00 | Tea'],
    ['a week on friday', '2027-01-01 20:00 | Tea'], ['a fortnight from friday', '2027-01-08 20:00 | Tea'], ['in a fortnight', '2027-01-06 20:00 | Tea'],
    ['friday in january', 'ask whichday: Friday, Jan 1 / Friday, Jan 8 / Friday, Jan 15 / Friday, Jan 22 / Friday, Jan 29'],
    ['next month on friday', 'ask whichday: Friday, Jan 1 / Friday, Jan 8 / Friday, Jan 15 / Friday, Jan 22 / Friday, Jan 29'],
    ['every friday starting next month', '2027-01-01 20:00 weekly | Tea'], ['every friday except christmas', 'ask day'],
    ['next weekend', 'ask whichday: Saturday, Dec 26 / Sunday, Dec 27 / Saturday, Jan 2 / Sunday, Jan 3'],
    ['not this friday but next friday', '2027-01-01 20:00 | Tea'], ['not this friday but the next one', 'ask day'],
    ['next month', 'ask day'],
  ]);
  check([
    ['schedule a live next week at 8 pm on friday called tea', '2027-01-01 20:00 | Tea'],
    ['schedule a live next month at 8 pm called tea >> the 25th', '2027-01-25 20:00 | Tea'],
    ['schedule a live next month at 8 pm called tea >> 25', '2027-01-25 20:00 | Tea'],
    ['schedule a live next month at 8 pm called tea >> friday >> the third one', '2027-01-15 20:00 | Tea'],
    ['schedule a live next weekend at 8 pm called tea >> saturday', 'ask whichday: Saturday, Dec 26 / Saturday, Jan 2'],
  ]);
  it('next weekend, said at the weekend, is the one after', () => {
    expect(got('schedule a live next weekend at 9 pm called tea', new Date(2026, 11, 27, 20))).toBe('ask whichday: Saturday, Jan 2 / Sunday, Jan 3');
    expect(got('schedule a live next weekend at 9 pm called tea', new Date(2026, 11, 26, 12))).toBe('ask whichday: Saturday, Jan 2 / Sunday, Jan 3');
  });
});

describe('words that move the time', () => check([
  ['schedule a live friday between 7 and 9 pm called tea', 'ask time'],
  ['schedule a live between 7 and 8 pm tomorrow called tea', 'ask time'],
  ['schedule a live for ten minutes to eight pm tomorrow called tea', '2026-12-24 19:50 | Tea'],
  ['schedule a live friday half an hour before 8 pm called tea', '2026-12-25 19:30 | Tea'],
  ['schedule a live friday an hour after 7 pm called tea', '2026-12-25 20:00 | Tea'],
  ['schedule a live friday right before midnight called tea', 'ask time'],
  ['schedule a live friday after 8 pm called tea', 'ask time'],
  ['schedule a live friday no later than 9 pm called tea', 'ask time'],
  ['schedule a live friday at 25:00 called tea', 'ask time'],
  ['schedule a live friday at 9 pm instead of 8 called tea', '2026-12-25 21:00 | Tea'],
  ...['california time', 'denver time', 'arizona time', 'west coast time', 'texas time', 'dubai time', 'bora bora time', 'in paris'].map((z): [string, string] => [`schedule a live friday at 8 pm ${z} called tea`, 'ask time']),
  ...['eastern', 'my time', 'new york time', 'atlanta time'].map((z): [string, string] => [`schedule a live friday at 8 pm ${z} called tea`, '2026-12-25 20:00 | Tea']),
  ['schedule story time friday at 8 pm', '2026-12-25 20:00 | Story time'],
]));

describe('putting it right', () => {
  const nails = 'schedule a live friday at 8 pm called nails >> ';
  const noName = 'schedule a live friday at 8 pm >> ';
  const either = 'schedule a live next friday at 8 pm >> ';
  check([
    // Asked for the name
    [`${noName}make it 9`, 'ask title 2026-12-25 21:00'], [`${noName}change it to 9 pm`, 'ask title 2026-12-25 21:00'], [`${noName}wait make it saturday`, 'ask title 2026-12-26 20:00'], [`${noName}an hour later`, 'ask title 2026-12-25 21:00'], [`${noName}saturday`, 'ask title 2026-12-26 20:00'],
    [`${noName}make it pop`, '2026-12-25 20:00 | Make it pop'], [`${noName}friday night`, '2026-12-25 20:00 | Friday night'], [`${noName}taco tuesday`, '2026-12-25 20:00 | Taco tuesday'], [`${noName}no filter friday`, '2026-12-25 20:00 | No filter friday'], [`${noName}not your average monday`, '2026-12-25 20:00 | Not your average monday'], [`${noName}call it make it 9`, '2026-12-25 20:00 | Make it 9'],
    // One of two days
    [`${either}the 1st`, 'ask title 2027-01-01 20:00'], [`${either}the first one`, 'ask title 2026-12-25 20:00'], [`${either}the first`, 'ask whichday: Friday, Dec 25 / Friday, Jan 1'], [`${either}friday`, 'ask whichday: Friday, Dec 25 / Friday, Jan 1'],
    [`${either}not the 25th`, 'ask title 2027-01-01 20:00'], [`${either}not this week`, 'ask title 2027-01-01 20:00'], [`${either}the later one`, 'ask title 2027-01-01 20:00'], [`${either}january`, 'ask title 2027-01-01 20:00'], [`${either}this friday`, 'ask title 2026-12-25 20:00'],
    // An hour with no AM or PM is near the one it replaces
    ['schedule a live friday at 11 am called nails >> make it 1', '2026-12-25 13:00 | Nails'], ['schedule a live friday at 11 am called nails >> make it 2', '2026-12-25 14:00 | Nails'],
    ['schedule a live friday at 10 am called nails >> tomorrow at 3', 'ask half: 3:00 AM / 3:00 PM'],
    [`${nails}make it 12`, 'ask half: 12 noon / 12 midnight later that night'], [`${nails}make it 12 >> pm`, '2026-12-25 12:00 | Nails'], [`${nails}make it 12 >> midnight`, '2026-12-26 00:00 | Nails'],
    [`${nails}make it 1 am`, 'ask midnight: Tomorrow night / Friday night'], [`${nails}make it 1 am >> friday`, '2026-12-26 01:00 | Nails'],
    ['schedule a live tonight at midnight called nails >> make it 11', '2026-12-23 23:00 | Nails'], ['schedule a live tonight at midnight called nails >> tomorrow instead', '2026-12-25 00:00 | Nails'],
    ['schedule a live friday night at 1 am called nails >> make it saturday', '2026-12-27 01:00 | Nails'],
    // The other half of the day
    [`${nails}morning`, '2026-12-25 08:00 | Nails'], [`${nails}in the morning`, '2026-12-25 08:00 | Nails'], [`${nails}actually morning`, '2026-12-25 08:00 | Nails'], [`${nails}am not pm`, '2026-12-25 08:00 | Nails'], [`${nails}in the afternoon`, 'ask time'],
    // What it is not
    [`${nails}not friday`, 'ask day'], [`${nails}not saturday`, '2026-12-25 20:00 | Nails'], [`${nails}no 7 not 8`, '2026-12-25 19:00 | Nails'], [`${nails}no not friday saturday`, '2026-12-26 20:00 | Nails'],
    ['schedule a live every friday at 8 pm called nails >> not every week', '2026-12-25 20:00 | Nails'], ['schedule a live every friday at 8 pm called nails >> just once', '2026-12-25 20:00 | Nails'],
    // By how much
    [`${nails}an hour later`, '2026-12-25 21:00 | Nails'], [`${nails}10 minutes earlier`, '2026-12-25 19:50 | Nails'], [`${nails}half an hour earlier`, '2026-12-25 19:30 | Nails'], [`${nails}a week later`, '2027-01-01 20:00 | Nails'], [`${nails}make it the next day`, '2026-12-26 20:00 | Nails'],
    [`${nails}5 hours later >> a day later`, '2026-12-27 01:00 | Nails'], [`${nails}push it back an hour`, 'ask time'], [`${nails}a bit later`, 'ask time'], [`${nails}change the day >> monday`, '2026-12-28 20:00 | Nails'], [`${nails}the friday after`, 'ask day'],
  ]);
  it('does not offer the day they just ruled out', () => {
    const t = talk(`${nails}not friday`).turn;
    expect(t.kind === 'ask' && t.chips.map((c) => c.label)).toEqual(['Today', 'Tomorrow', 'Saturday', 'Sunday']);
  });
  it('a week later is the same clock time when the clocks change', () => {
    expect(got('schedule a live sunday at 8 pm called nails >> a week later', new Date(2027, 2, 5, 12))).toBe('2027-03-14 20:00 | Nails');
  });
  it('just after midnight the night is called tonight', () => {
    const t = talk('schedule a live today at midnight called tea', new Date(2026, 11, 24, 0, 30)).turn;
    expect(t.kind === 'ask' ? t.chips.map((c) => c.label).join() : t.kind).not.toContain('Today night');
  });
});

describe('money: only the stretch that was asked for', () => {
  const ask = ['between monday and wednesday', 'monday to wednesday', 'from tuesday to thursday', 'last friday and saturday', 'before friday', 'since last week', 'since yesterday', 'after friday', 'up to friday', 'friday through sunday', 'every friday', 'last week and this week'];
  check(ask.map((p) => [`how much did i make ${p}`, 'ask period']));
  check([
    ['how much did i make over the last week', 'earned In the last 7 days'], ['how much did i make in the last month', 'earned In the last 30 days'], ['how much did i make last week', 'earned The 7 days before this week'], ['how much did i make last month', 'earned Last month'],
    ...['from memberships this week', 'from my members this week', 'from subscriptions this month'].map((p): [string, string] => [`how much did i make ${p}`, 'no: I can only add up gifts so far, not memberships or anything else.']),
  ]);
  it('last Friday, said on a Friday, is not today', () => {
    const t = talk('how much did i make last friday', new Date(2026, 11, 25, 12)).turn;
    expect(t.kind === 'earned' && at(t.period.from)).toBe('2026-12-18 00:00');
  });
});

describe('names of shows stay whole', () => {
  check([
    ['called taco tuesday at 7 pm', '2026-12-29 19:00 | Taco tuesday'], ['called taco tuesday tuesday at 7 pm', '2026-12-29 19:00 | Taco tuesday'], ['called motivation monday at 9 am', '2026-12-28 09:00 | Motivation monday'], ['called sunday funday at 3 pm', '2026-12-27 15:00 | Sunday funday'],
    ['called game night friday at 7 pm', '2026-12-25 19:00 | Game night'], ['called date night at 7 pm saturday', '2026-12-26 19:00 | Date night'], ['called ladies night for friday at 8 pm', '2026-12-25 20:00 | Ladies night'], ['called open mic night friday 9 pm', '2026-12-25 21:00 | Open mic night'], ['called 90s night on friday at 8 pm', '2026-12-25 20:00 | 90s night'], ['called good morning on saturday at 9 am', '2026-12-26 09:00 | Good morning'],
    ['called black friday deals saturday at 9 pm', '2026-12-26 21:00 | Black friday deals'], ['called nails tomorrow night at 8', '2026-12-24 20:00 | Nails'], ['called texas hold em friday at 8 pm', '2026-12-25 20:00 | Texas hold em'],
    ['friday at 8 pm called tea and tell my fans', '2026-12-25 20:00 | Tea'], ['called tea and tell my fans friday at 8 pm', '2026-12-25 20:00 | Tea'], ['friday at 8 pm called show and tell', '2026-12-25 20:00 | Show and tell'],
  ].map(([a, b]) => [`schedule a live ${a}`, b]));
  check([
    ['schedule family funday saturday at 3 pm', '2026-12-26 15:00 | Family funday'], ['schedule girls night friday at 7', '2026-12-25 19:00 | Girls night'], ['schedule my new years eve party for thursday at 11 pm', '2026-12-24 23:00 | New years eve party'], ['schedule taco tuesday for 7 pm', '2026-12-29 19:00 | Taco tuesday'],
    ['schedule a cash out for friday', "no: I can't do that yet."],
  ]);
  it('says that it cannot tell anyone', () => {
    const t = talk('schedule a live friday at 8 pm called tea and tell my fans').turn;
    expect(t.kind === 'schedule' && t.also).toBe(true);
  });
});
