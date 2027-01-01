// Date maths for meal-plan calendar dates (spec §8.3): dates are YYYY-MM-DD
// strings; all arithmetic goes through UTC-midnight Date maths so DST cannot
// cause off-by-one errors, and formatting goes through Intl.DateTimeFormat
// pinned to UTC (a UTC-midnight instant formatted in a negative-offset zone
// would otherwise show the previous day).

const MS_PER_DAY = 86_400_000

const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/

/** YYYY-MM-DD string for a UTC-midnight timestamp. */
const toDateString = (timestamp: number): string =>
  new Date(timestamp).toISOString().slice(0, 10)

/**
 * True when date is a REAL YYYY-MM-DD calendar date: the shape matches and
 * the date round-trips through UTC-midnight Date maths. Bare Date.UTC rolls
 * impossible dates over (2026-02-30 → 2026-03-02, 2026-13-01 → 2027-01-01),
 * so the round-trip — not the shape — is what proves existence
 * (final-review finding C2). Exported for validate.ts's API-boundary check,
 * which needs a boolean, not a throw. Note: years 0000–0099 do not
 * round-trip (Date.UTC maps them to 1900+year) and are therefore rejected —
 * fail-loud, and irrelevant for a household meal planner.
 */
export const isCalendarDate = (date: string): boolean => {
  if (!DATE_SHAPE.test(date)) return false
  const [year, month, day] = date.split('-').map(Number)
  return toDateString(Date.UTC(year, month - 1, day)) === date
}

/**
 * UTC-midnight timestamp for a YYYY-MM-DD calendar date. THROWS on input
 * that is not a real calendar date (final-review finding C2): the old bare
 * Date.UTC silently rolled impossible dates over, corrupting every
 * downstream computation. All callers (addDays, isCurrentPlan, formatDate)
 * inherit the throw; a corrupt stored startDate thus surfaces as a logged
 * 500 (fail closed), never a silent rollover.
 */
const utcMidnight = (date: string): number => {
  if (!isCalendarDate(date)) {
    throw new Error(
      `not a real YYYY-MM-DD calendar date: ${JSON.stringify(date)}`,
    )
  }
  const [year, month, day] = date.split('-').map(Number)
  return Date.UTC(year, month - 1, day)
}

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

/**
 * The LOCAL calendar date of `now` as a YYYY-MM-DD string — the one place
 * local time enters the date maths (everything else stays UTC-midnight,
 * see the module header): "today" for current-plan detection and for
 * rendering today's meals is the user's local today, not the UTC date —
 * near midnight the two differ, and a UTC-based "today" would show
 * yesterday's or tomorrow's meals. The clock is injected (house rule: never
 * read inside pure functions). The output always has the YYYY-MM-DD shape
 * (zero-padded), so it feeds isCalendarDate/utcMidnight directly.
 */
export const todayLocal = (now: Date): string => {
  const year = String(now.getFullYear()).padStart(4, '0')
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/**
 * The index of `date` within a plan that starts on `start`: the whole days
 * between the two calendar dates through UTC-midnight maths, so a DST
 * switch inside the span cannot shift the count (Review Focus 2). Negative
 * when `date` is before `start`; callers compare the result against the
 * plan's day count (the day at this index is "today" when the plan is
 * current). THROWS on input that is not a real calendar date, like every
 * other caller of utcMidnight (final-review finding C2).
 */
export const dayIndex = (start: string, date: string): number =>
  (utcMidnight(date) - utcMidnight(start)) / MS_PER_DAY
