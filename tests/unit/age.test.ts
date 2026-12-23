import { describe, expect, it } from 'vitest';
import { ageOn, isPossibleBirthDate, isTimeZone, todayIn, isLikelySlip } from '../../server/src/utils/age';
import { withoutBirthDate } from '../../server/src/config/sentry';
import { ageOf, ageStepFor, isLikelySlip as phoneSlip, readBirthDate } from '../../client/src/lib/birthDate';

const d = (text: string) => { const [year, month, day] = text.split('-').map(Number); return { year, month, day }; };
const age = (born: string, today: string) => ageOn(d(born), d(today));

describe('age in calendar days', () => {
  it('turns 18 on the birthday, not the day before', () => {
    expect(age('2008-12-23', '2026-12-22')).toBe(17);
    expect(age('2008-12-23', '2026-12-23')).toBe(18);
    expect(age('2008-12-23', '2026-12-24')).toBe(18);
  });
  it('counts across the turn of a year and a month', () => {
    expect(age('2008-12-31', '2026-12-30')).toBe(17);
    expect(age('2009-01-01', '2026-12-31')).toBe(17);
    expect(age('2009-01-01', '2027-01-01')).toBe(18);
    expect(age('2008-03-31', '2026-03-30')).toBe(17);
  });
  it('someone born on Feb 29 turns 18 on Mar 1, and on Feb 29 in a leap year', () => {
    expect(age('2008-02-29', '2026-02-28')).toBe(17);
    expect(age('2008-02-29', '2026-03-01')).toBe(18);
    expect(age('2008-02-29', '2028-02-28')).toBe(19);
    expect(age('2008-02-29', '2028-02-29')).toBe(20);
  });
});

describe("today, where the person is", () => {
  const now = new Date('2026-12-23T04:30:00Z'); // still the 22nd in New York, the 23rd in London
  it.each([
    ['America/New_York', '2026-12-22'], ['America/Los_Angeles', '2026-12-22'], ['Europe/London', '2026-12-23'],
    ['Pacific/Auckland', '2026-12-23'], ['Asia/Kolkata', '2026-12-23'],
  ])('%s', (zone, date) => expect(todayIn(zone, now)).toEqual(d(date)));
  it('makes a birthday count at local midnight, on both sides of the world', () => {
    const born = d('2008-12-23');
    expect(ageOn(born, todayIn('Europe/London', now))).toBe(18);
    expect(ageOn(born, todayIn('America/New_York', now))).toBe(17);
    expect(ageOn(born, todayIn('America/New_York', new Date('2026-12-23T05:00:00Z')))).toBe(18);
    expect(ageOn(born, todayIn('Pacific/Kiritimati', new Date('2026-12-22T10:00:00Z')))).toBe(18);
  });
  it('is right on both sides of a clock change', () => {
    expect(todayIn('America/New_York', new Date('2026-03-08T04:59:00Z'))).toEqual(d('2026-03-07'));
    expect(todayIn('America/New_York', new Date('2026-03-09T03:59:00Z'))).toEqual(d('2026-03-08'));
  });
  it('falls back to New York for a missing or made-up zone', () => {
    for (const zone of [undefined, null, '', 'Mars/Base', 'x'.repeat(99)]) expect(todayIn(zone, now)).toEqual(d('2026-12-22'));
    expect(isTimeZone('Mars/Base')).toBe(false);
    expect(isTimeZone(5)).toBe(false);
  });
});

describe('dates that cannot be a birth date', () => {
  const today = d('2026-12-23');
  it.each(['2001-02-30', '2001-02-29', '1900-02-29', '2001-04-31', '2001-13-01', '2001-00-10', '2001-01-00', '2026-12-24', '2027-01-01', '1905-12-23', '0099-01-01', '99-01-01'])(
    'refuses %s', (text) => expect(isPossibleBirthDate(d(text), today)).toBe(false),
  );
  it.each(['2000-02-29', '2026-12-23', '1906-12-23', '1905-12-24', '1990-05-01', '2015-07-04'])(
    'takes %s', (text) => expect(isPossibleBirthDate(d(text), today)).toBe(true),
  );
  it('refuses parts of a day', () => expect(isPossibleBirthDate({ year: 2000, month: 1.5, day: 2 }, today)).toBe(false));
});

describe('the form', () => {
  const today = new Date(2026, 11, 23, 9);
  it('reads a date', () => expect(readBirthDate('2', '29', '2008', today)).toEqual({ date: d('2008-02-29') }));
  it.each([['', '1', '1990'], ['1', '', '1990'], ['1', '1', ''], ['2', '30', '1990'], ['1', '1', '90'], ['12', '24', '2026'], ['1', '1', '1900']])(
    'says what is wrong with %s/%s/%s, and never says an age', (m, day, y) => {
      const read = readBirthDate(m, day, y, today) as { problem: string };
      expect(read.problem).toBeTruthy();
      expect(read.problem).not.toMatch(/18|age|old/i);
    },
  );
  it('knows which refusals are about age', () => {
    expect(['BIRTH_DATE_NEEDED', 'UNDER_18', 'NOPE', undefined].map(ageStepFor)).toEqual(['ask', 'under', null, null]);
  });
});

it('error reports leave out the body of a birth date request, and no other', () => {
  const report = (url: string) => withoutBirthDate({ request: { url, data: 'x' } }).request.data;
  expect(report('https://api.test/api/age')).toBeUndefined();
  expect(report('https://api.test/api/admin/users/u1/birth-date')).toBeUndefined();
  expect(report('https://api.test/api/streams')).toBe('x');
  expect(withoutBirthDate({})).toEqual({});
});

describe('the age a date makes', () => {
  const at = new Date(2026, 11, 23);
  it.each([['1992-12-23', 34], ['1992-12-24', 33], ['2008-12-23', 18], ['2008-12-24', 17], ['2023-01-01', 3]])('%s makes %i, on the phone and on the server', (born, age) => {
    expect(ageOf(d(born), at)).toBe(age);
    expect(ageOn(d(born), d('2026-12-23'))).toBe(age);
  });
  it('calls the same ages a likely slip on both sides', () => {
    for (let age = 0; age <= 121; age++) expect(phoneSlip(age)).toBe(isLikelySlip(age));
    expect([12, 13, 110, 111].map(isLikelySlip)).toEqual([true, false, false, true]);
  });
});
