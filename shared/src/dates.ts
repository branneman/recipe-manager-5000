// Date maths for meal-plan calendar dates (spec §8.3): dates are YYYY-MM-DD
// strings; all arithmetic goes through UTC-midnight Date maths so DST cannot
// cause off-by-one errors, and formatting goes through Intl.DateTimeFormat
// pinned to UTC (a UTC-midnight instant formatted in a negative-offset zone
// would otherwise show the previous day).

const MS_PER_DAY = 86_400_000

/** UTC-midnight timestamp for a YYYY-MM-DD calendar date. */
const utcMidnight = (date: string): number => {
  const [year, month, day] = date.split('-').map(Number)
  return Date.UTC(year, month - 1, day)
}

/** YYYY-MM-DD string for a UTC-midnight timestamp. */
const toDateString = (timestamp: number): string =>
  new Date(timestamp).toISOString().slice(0, 10)

/** Adds (or subtracts) days to a YYYY-MM-DD calendar date, DST-safe. */
export const addDays = (date: string, days: number): string =>
  toDateString(utcMidnight(date) + days * MS_PER_DAY)

/**
 * Minimal plan shape isCurrentPlan needs; the domain MealPlan (types.ts)
 * satisfies it structurally. `today` is injected (house rule: the clock is
 * injected, never read inside pure functions). startDate is null when the
 * plan has no start yet (added via the name dialog, not yet edited — see
 * types.ts).
 */
export interface PlanDates {
  startDate: string | null
  days: readonly unknown[]
}

/**
 * Current-plan detection, ported from legacy isCurrentMealPlan
 * (src/util/sorting.js) at calendar-date granularity. A plan with no days is
 * never current; a plan with no start date is never current either — legacy
 * behaved the same accidentally (DateTime.fromISO(undefined) yields an
 * invalid DateTime and every comparison against it is false), here it is
 * loud and explicit (ruling R-1.1-1). Otherwise today is current when it is
 * one of the plan's days: start .. start + days − 1. Legacy compares
 * instants (`now <= from.plus({ days })`) and its test of record (src/util/sorting.test.js,
 * "returns true if mealplan is on its last day") pins the last current DAY as
 * start + days − 1; the single inclusive instant at start+days midnight is not
 * a calendar day of the plan, so the end bound is exclusive at date
 * granularity.
 */
export const isCurrentPlan = (plan: PlanDates, today: string): boolean => {
  if (plan.startDate === null) return false

  const days = plan.days.length
  if (days < 1) return false

  const from = utcMidnight(plan.startDate)
  const to = from + days * MS_PER_DAY
  const t = utcMidnight(today)

  return from <= t && t < to
}

/**
 * Formats a YYYY-MM-DD calendar date for display, porting the legacy luxon
 * shape 'ccc dd LLL' (weekday, day, month — e.g. "Sun 29 Mar" in en-GB).
 * timeZone: 'UTC' is mandatory (see module header).
 */
export const formatDate = (date: string, locale: string): string =>
  new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(utcMidnight(date)))
