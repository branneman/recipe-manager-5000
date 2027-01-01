import { addDays, formatDate, isCurrentPlan } from './dates.ts'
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
