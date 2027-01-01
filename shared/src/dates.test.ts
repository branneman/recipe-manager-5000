import {
  addDays,
  dayIndex,
  formatDate,
  isCalendarDate,
  isCurrentPlan,
  todayLocal,
} from './dates.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

// Spec §8.3: meal-plan dates are calendar dates (YYYY-MM-DD); arithmetic goes
// through UTC-midnight Date maths so DST cannot cause off-by-one errors, and
// formatting goes through Intl.DateTimeFormat. These tests must pass under any
// TZ — they are run under both Europe/Amsterdam and Pacific/Auckland.
//
// The isCurrentPlan cases mirror the isCurrentMealPlan cases of
// src/util/sorting.test.js (behaviour spec of record) at calendar-date
// granularity: same situations, same expected booleans.

const days = (n: number): unknown[] =>
  Array.from({ length: n }, (_, i) => ({ day: i }))

describe('addDays()', () => {
  it('adds one day across the spring DST boundary (Europe/Amsterdam switches 2026-03-29)', () => {
    assert.strictEqual(addDays('2026-03-28', 1), '2026-03-29')
  })

  it('adds one day across the autumn DST boundary (Europe/Amsterdam switches 2026-10-25)', () => {
    assert.strictEqual(addDays('2026-10-24', 1), '2026-10-25')
  })

  it('subtracts one day back across the spring DST boundary', () => {
    assert.strictEqual(addDays('2026-03-29', -1), '2026-03-28')
  })

  it('crosses a month boundary in a non-leap year', () => {
    assert.strictEqual(addDays('2026-02-28', 1), '2026-03-01')
    assert.strictEqual(addDays('2026-03-01', -1), '2026-02-28')
  })

  it('crosses a year boundary', () => {
    assert.strictEqual(addDays('2026-12-31', 1), '2027-01-01')
    assert.strictEqual(addDays('2027-01-01', -1), '2026-12-31')
  })

  it('handles a leap day', () => {
    assert.strictEqual(addDays('2028-02-28', 1), '2028-02-29')
    assert.strictEqual(addDays('2028-03-01', -1), '2028-02-29')
  })

  it('adds zero days', () => {
    assert.strictEqual(addDays('2026-03-28', 0), '2026-03-28')
  })

  it('adds many days at once', () => {
    assert.strictEqual(addDays('2026-01-01', 365), '2027-01-01')
  })
})

describe('isCurrentPlan()', () => {
  // Mirrors of the legacy isCurrentMealPlan cases: start 2022-06-01 with
  // 5 days (legacy days object {0..4} → ordered array of length 5).

  it('returns true if today is between plan start and end', () => {
    const plan = { startDate: '2022-06-01', days: days(5) }
    assert.strictEqual(isCurrentPlan(plan, '2022-06-03'), true)
  })

  it('returns false if today is before plan start', () => {
    const plan = { startDate: '2022-06-01', days: days(5) }
    assert.strictEqual(isCurrentPlan(plan, '2022-05-30'), false)
  })

  it('returns false if today is after plan end', () => {
    const plan = { startDate: '2022-06-01', days: days(5) }
    assert.strictEqual(isCurrentPlan(plan, '2022-06-10'), false)
  })

  it('returns true if the plan is on its last day', () => {
    const plan = { startDate: '2022-06-01', days: days(5) }
    assert.strictEqual(isCurrentPlan(plan, '2022-06-05'), true)
  })

  it('returns false if the plan has no days', () => {
    const plan = { startDate: '2022-06-01', days: days(0) }
    assert.strictEqual(isCurrentPlan(plan, '2022-06-01'), false)
  })

  it('returns false when the plan has no start date (null)', () => {
    // A plan added via the name dialog has no start until it is edited —
    // the legacy add flow writes {id, name} only
    // (src/pages/meal-plans/index.jsx handleAddDialogSubmit; spec §5.3,
    // §7.3). Such a plan is never current. Legacy behaved the same
    // accidentally (DateTime.fromISO(undefined) → invalid → all comparisons
    // false); here it is explicit (ruling R-1.1-1).
    const plan = { startDate: null, days: days(5) }
    assert.strictEqual(isCurrentPlan(plan, '2022-06-03'), false)
    assert.strictEqual(isCurrentPlan(plan, '2026-01-01'), false)
  })

  it('returns true on the first day', () => {
    const plan = { startDate: '2022-06-01', days: days(5) }
    assert.strictEqual(isCurrentPlan(plan, '2022-06-01'), true)
  })

  it('treats start + days as the first non-current day (last current day is start + days − 1)', () => {
    // Legacy test of record (src/util/sorting.test.js, "returns true if
    // mealplan is on its last day"): a 5-day plan from 2022-06-01 has days
    // 06-01..06-05 and is current through 06-05T23:59:59.999Z. Legacy compares
    // instants (`now <= from.plus({ days })`); the single inclusive instant at
    // start+days midnight is not a calendar day of the plan, so at
    // calendar-date granularity the last current day is start + days − 1.
    const plan = { startDate: '2022-06-01', days: days(5) }
    assert.strictEqual(isCurrentPlan(plan, '2022-06-05'), true)
    assert.strictEqual(isCurrentPlan(plan, '2022-06-06'), false)
    assert.strictEqual(isCurrentPlan(plan, '2022-06-07'), false)
  })

  it('spans a DST switch without off-by-one (start 2026-03-28, 3 days)', () => {
    // Europe/Amsterdam switches to DST on 2026-03-29, inside this plan.
    // A 3-day plan from 2026-03-28 covers 03-28..03-30 only.
    const plan = { startDate: '2026-03-28', days: days(3) }
    assert.strictEqual(isCurrentPlan(plan, '2026-03-28'), true)
    assert.strictEqual(isCurrentPlan(plan, '2026-03-29'), true)
    assert.strictEqual(isCurrentPlan(plan, '2026-03-30'), true)
    assert.strictEqual(isCurrentPlan(plan, '2026-03-31'), false)
    assert.strictEqual(isCurrentPlan(plan, '2026-04-01'), false)
    assert.strictEqual(isCurrentPlan(plan, '2026-03-27'), false)
  })
})

describe('isCalendarDate()', () => {
  // The shared round-trip check: shape AND existence on the proleptic
  // calendar. Exported for validate.ts's API-boundary check (C2b).

  it('accepts real dates, including leap day and DST-boundary days', () => {
    for (const date of [
      '2026-01-01',
      '2026-02-28',
      '2026-03-29',
      '2026-10-25',
      '2026-12-31',
      '2028-02-29',
      '2027-02-28',
    ]) {
      assert.strictEqual(isCalendarDate(date), true, date)
    }
  })

  it('rejects impossible calendar dates', () => {
    for (const date of [
      '2026-02-30',
      '2026-02-29',
      '2026-04-31',
      '2026-13-01',
      '2026-00-10',
      '2026-01-00',
      '2026-01-32',
    ]) {
      assert.strictEqual(isCalendarDate(date), false, date)
    }
  })

  it('rejects malformed shapes', () => {
    for (const date of [
      '',
      '2026-3-9',
      '29-03-2026',
      'next monday',
      '2026-03-29T00:00:00.000Z',
      ' 2026-03-29',
    ]) {
      assert.strictEqual(isCalendarDate(date), false, date)
    }
  })
})

describe('impossible calendar dates (final-review finding C2)', () => {
  // Bare Date.UTC rolls 2026-02-30 over to 2026-03-02 silently; every
  // caller must now fail loudly instead. utcMidnight itself is module-
  // private, so the throw is pinned through its public callers.

  it('addDays throws on an impossible date instead of rolling over', () => {
    assert.throws(() => addDays('2026-02-30', 1), /2026-02-30/)
    assert.throws(() => addDays('2026-13-01', 1), /2026-13-01/)
    assert.throws(() => addDays('2026-02-29', 1), /2026-02-29/)
  })

  it('addDays throws on a malformed shape', () => {
    assert.throws(() => addDays('2026-3-9', 1), /2026-3-9/)
    assert.throws(() => addDays('next monday', 1), /next monday/)
  })

  it('isCurrentPlan throws on a corrupt stored startDate (fail closed)', () => {
    // A corrupt start_date in the DB is out-of-band tampering; the throw
    // surfaces as a logged 500, never a silently-rolled-over comparison.
    const plan = { startDate: '2026-02-30', days: days(5) }
    assert.throws(() => isCurrentPlan(plan, '2026-03-02'), /2026-02-30/)
  })

  it('isCurrentPlan throws on a malformed today', () => {
    const plan = { startDate: '2026-03-01', days: days(5) }
    assert.throws(() => isCurrentPlan(plan, '2026-13-01'), /2026-13-01/)
  })

  it('formatDate throws on an impossible date', () => {
    assert.throws(() => formatDate('2026-02-30', 'en-GB'), /2026-02-30/)
  })

  it('valid dates still work through every caller (leap day, DST boundaries)', () => {
    assert.strictEqual(addDays('2028-02-29', 1), '2028-03-01')
    assert.strictEqual(addDays('2028-03-01', -1), '2028-02-29')
    assert.strictEqual(addDays('2026-03-28', 1), '2026-03-29')
    const plan = { startDate: '2028-02-29', days: days(2) }
    assert.strictEqual(isCurrentPlan(plan, '2028-02-29'), true)
    assert.strictEqual(isCurrentPlan(plan, '2028-03-01'), true)
    assert.strictEqual(isCurrentPlan(plan, '2028-03-02'), false)
    assert.match(formatDate('2028-02-29', 'en-GB'), /29 Feb/)
  })
})

describe('todayLocal()', () => {
  // The one place local time enters the date maths: "today" for
  // current-plan detection and today's-meals rendering is the user's LOCAL
  // calendar date, not the UTC date. These tests must pass under both
  // TZ=Europe/Amsterdam and TZ=Pacific/Auckland — so fixed expectations are
  // only asserted for instants where both zones agree on the local date
  // (UTC time of day ≤ 10:00 keeps Amsterdam (+1/+2) and Auckland (+12/+13)
  // on the same calendar day), and every other instant is cross-checked
  // against an independent local-date implementation (Intl en-CA yields
  // YYYY-MM-DD in the process's own zone).

  const localDateViaIntl = (now: Date): string =>
    new Intl.DateTimeFormat('en-CA', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now)

  it('matches an independent local-date implementation across zones and DST', () => {
    for (const iso of [
      '2026-01-01T00:30:00.000Z',
      '2026-01-01T11:30:00.000Z', // Amsterdam and Auckland disagree here
      '2026-03-29T00:30:00.000Z', // Amsterdam springs forward this day
      '2026-03-29T12:00:00.000Z',
      '2026-06-30T23:30:00.000Z',
      '2026-10-25T00:30:00.000Z', // Amsterdam falls back this day
      '2026-10-25T12:00:00.000Z',
      '2026-12-31T23:00:00.000Z',
    ]) {
      const now = new Date(iso)
      assert.strictEqual(todayLocal(now), localDateViaIntl(now), iso)
    }
  })

  it('formats the local calendar date as YYYY-MM-DD where both test zones agree', () => {
    // UTC time of day ≤ 10:00: Amsterdam (+1/+2) and Auckland (+12/+13)
    // are both still on the same calendar day, so the expectation holds
    // under either TZ.
    assert.strictEqual(
      todayLocal(new Date('2026-03-29T05:00:00.000Z')),
      '2026-03-29',
    )
    assert.strictEqual(
      todayLocal(new Date('2026-10-25T05:00:00.000Z')),
      '2026-10-25',
    )
    assert.strictEqual(
      todayLocal(new Date('2026-12-31T08:00:00.000Z')),
      '2026-12-31',
    )
  })

  it('zero-pads month and day (YYYY-MM-DD shape, not YYYY-M-D)', () => {
    assert.strictEqual(
      todayLocal(new Date('2026-01-05T08:00:00.000Z')),
      '2026-01-05',
    )
    assert.match(
      todayLocal(new Date('2026-01-05T08:00:00.000Z')),
      /^\d{4}-\d{2}-\d{2}$/,
    )
  })
})

describe('dayIndex()', () => {
  // The index of a calendar date within a plan that starts on `start`:
  // whole days between the two dates through UTC-midnight maths, so DST
  // cannot shift the count. Negative when the date is before the start;
  // callers compare the result against the plan's day count.

  it('returns 0 on the start date itself', () => {
    assert.strictEqual(dayIndex('2026-03-28', '2026-03-28'), 0)
  })

  it('counts whole days forward', () => {
    assert.strictEqual(dayIndex('2026-03-28', '2026-03-30'), 2)
    assert.strictEqual(dayIndex('2026-01-01', '2026-01-01'), 0)
    assert.strictEqual(dayIndex('2026-01-01', '2027-01-01'), 365)
  })

  it('returns a negative index before the start', () => {
    assert.strictEqual(dayIndex('2026-03-28', '2026-03-27'), -1)
    assert.strictEqual(dayIndex('2026-03-28', '2026-01-01'), -86)
  })

  it('crosses the spring DST boundary without off-by-one (Europe/Amsterdam switches 2026-03-29)', () => {
    assert.strictEqual(dayIndex('2026-03-28', '2026-03-29'), 1)
    assert.strictEqual(dayIndex('2026-03-28', '2026-03-30'), 2)
    assert.strictEqual(dayIndex('2026-03-29', '2026-03-28'), -1)
  })

  it('crosses the autumn DST boundary without off-by-one (Europe/Amsterdam switches 2026-10-25)', () => {
    assert.strictEqual(dayIndex('2026-10-24', '2026-10-25'), 1)
    assert.strictEqual(dayIndex('2026-10-24', '2026-10-26'), 2)
    assert.strictEqual(dayIndex('2026-10-25', '2026-10-24'), -1)
  })

  it('crosses month and year boundaries', () => {
    assert.strictEqual(dayIndex('2026-02-28', '2026-03-01'), 1)
    assert.strictEqual(dayIndex('2026-12-31', '2027-01-02'), 2)
    assert.strictEqual(dayIndex('2028-02-28', '2028-03-01'), 2) // leap year
  })

  it('throws on an impossible calendar date instead of rolling over', () => {
    assert.throws(() => dayIndex('2026-02-30', '2026-03-01'), /2026-02-30/)
    assert.throws(() => dayIndex('2026-03-01', '2026-13-01'), /2026-13-01/)
    assert.throws(() => dayIndex('next monday', '2026-03-01'), /next monday/)
  })
})

describe('formatDate()', () => {
  // Shape ports the legacy luxon format 'ccc dd LLL' (e.g. "zo 29 mrt" in
  // nl-NL). timeZone: 'UTC' is mandatory: the date is a UTC-midnight instant,
  // and formatting it in a negative-offset zone would show the previous day.

  it('formats a date with weekday, day and month', () => {
    assert.strictEqual(formatDate('2026-03-29', 'en-GB'), 'Sun 29 Mar')
    assert.strictEqual(formatDate('2026-03-28', 'en-GB'), 'Sat 28 Mar')
    assert.strictEqual(formatDate('2026-01-01', 'en-GB'), 'Thu 01 Jan')
  })

  it('formats the same calendar date regardless of the process time zone', () => {
    // Runs under both TZ=Europe/Amsterdam and TZ=Pacific/Auckland (and any
    // other zone): the expected string must not change.
    assert.strictEqual(formatDate('2026-10-25', 'en-GB'), 'Sun 25 Oct')
  })
})
