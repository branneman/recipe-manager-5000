import { isCalendarDate } from './dates.ts'

// Boundary validation for the API input shapes of spec §7.3. Pure functions:
// unknown in, FieldError[] out; an empty array means valid. The server
// (Task 1.5) maps a non-empty array to 400 { error: { code: 'validation',
// fields } }.
//
// What validation checks — and what it deliberately does not:
// - TYPES, REQUIRED fields and LIMITS only. Cleaning (trimming/deduping
//   tags, dropping empties) is normalise.ts's job (Task 0.3), so untrimmed
//   or empty tag strings are NOT errors here; wrong-typed input (tags not
//   an array, tags containing non-strings) IS. One exception, the phase-2
//   trim policy (plan-author call, flagged for owner review): a REQUIRED
//   string that is empty after trimming IS an error — recipe name, shopping
//   text, meal-plan name, meal-value text/recipeId, line id/text. The
//   client trims form input before sending.
// - Fields absent from the input (undefined) are skipped, except required
//   ones — so the same validator serves POST {name} and the full PUT
//   edit-form replace. JSON cannot carry undefined, so this only matters
//   for direct calls.
// - UNKNOWN EXTRA FIELDS ARE IGNORED (interpretation call): the server
//   picks the known fields when constructing the domain object, and
//   ignoring extras keeps the API forward-compatible. Rejecting them would
//   need a spec decision that §7.3 does not make.
// - startDate: null is ACCEPTED (ruling R-1.1-1 — POST /api/meal-plans
//   {name} creates a plan with no start); when present it must match
//   /^\d{4}-\d{2}-\d{2}$/ AND be a real calendar date — the round-trip
//   check (isCalendarDate from dates.ts) rejects impossible dates like
//   2026-02-30 with a field error (final-review finding C2), so a client
//   gets a 400 instead of a stored corrupt date that would silently roll
//   over downstream.
//
// Error shape (design choice, ruling 6): { field, message } — field is a
// dotted/indexed path ('tags[2]', 'ingredients[0].text', 'days[0].dinner');
// '$' means the whole input is not an object. validateMealValue's paths are
// relative to the value itself and prefixed 'value' ('value.text'); day
// meals inside validateMealPlan are prefixed 'days[i].<slot>'.
//
// Limits (interpretation calls, ruling 1 — the spec pins no numbers; §7.3
// says only "every failure returns 400 with field info"). Chosen
// conservatively, far above any real household value, so they only ever
// catch abuse or a broken client; the request body size limit (Task 1.3
// readJson) is the primary DoS bound:
// - name (recipe, meal plan): 200 chars — a single-line dialog name;
//   the longest real recipe name is a few dozen chars.
// - persons / timeMinutes: 50 chars — they stay text (spec §7.2, "no data
//   loss"); real values are '4' or '30 min'.
// - tags: 20 entries, each 50 chars — the legacy input is one
//   space-separated line; a household uses a handful of tags.
// - notes / source: 2000 chars — a paragraph plus URLs.
// - ingredients / steps: 200 lines each, line text 500 chars — a recipe
//   with 200 lines is already absurd; 500 chars covers long instructions.
// - line ids and recipeId: 100 chars — UUIDs are 36; headroom for other
//   id schemes.
// - shopping text and meal free text: 500 chars — short phrases, may
//   contain URLs.
// - days: no explicit count cap (not suggested by ruling 1; the body size
//   limit bounds it) — flagged for review.

export interface FieldError {
  field: string
  message: string
}

const NAME_MAX = 200
const PERSONS_MAX = 50
const TIME_MINUTES_MAX = 50
const TAGS_MAX = 20
const TAG_MAX = 50
const NOTES_MAX = 2000
const SOURCE_MAX = 2000
const LINES_MAX = 200
const LINE_TEXT_MAX = 500
const ID_MAX = 100
const MEAL_TEXT_MAX = 500
const SHOPPING_TEXT_MAX = 500

const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

interface StringRule {
  required: boolean
  max: number
  allowNull: boolean
}

const checkString = (
  errors: FieldError[],
  field: string,
  value: unknown,
  rule: StringRule,
): void => {
  if (value === undefined) {
    if (rule.required) errors.push({ field, message: 'is required' })
    return
  }
  if (value === null) {
    if (!rule.allowNull) {
      errors.push({ field, message: 'must be a string, not null' })
    }
    return
  }
  if (typeof value !== 'string') {
    errors.push({ field, message: 'must be a string' })
    return
  }
  if (rule.required && value.trim().length === 0) {
    // Phase-2 trim policy (plan-author call, flagged for owner review): a
    // required string that is empty AFTER TRIMMING is an error, not just a
    // literally empty one — '   ' is as useless as ''. Optional strings
    // (tags) are deliberately not trim-checked; cleaning them is
    // normalise.ts's job.
    errors.push({ field, message: 'must not be empty' })
    return
  }
  if (value.length > rule.max) {
    errors.push({
      field,
      message: `must be at most ${rule.max} characters`,
    })
  }
}

// Meal-value problems with paths relative to the value itself ('' = the
// value as a whole). Shared by validateMealValue (prefix 'value') and
// validateMealPlan's days (prefix 'days[i].<slot>').
const mealValueProblems = (input: unknown): FieldError[] => {
  // null is a valid empty slot (spec §7.2); undefined is not — a missing
  // value is a shape error, fail loudly.
  if (input === null) return []
  if (!isRecord(input)) {
    return [{ field: '', message: 'must be null, { text } or { recipeId }' }]
  }
  const hasText = input.text !== undefined
  const hasRecipeId = input.recipeId !== undefined
  if (hasText === hasRecipeId) {
    return [
      {
        field: '',
        message: 'must have exactly one of text or recipeId',
      },
    ]
  }
  if (hasText) {
    const errors: FieldError[] = []
    checkString(errors, 'text', input.text, {
      required: true,
      max: MEAL_TEXT_MAX,
      allowNull: false,
    })
    return errors
  }
  const errors: FieldError[] = []
  checkString(errors, 'recipeId', input.recipeId, {
    required: true,
    max: ID_MAX,
    allowNull: false,
  })
  return errors
}

/**
 * Validates one meal slot of spec §7.2: exactly null | { text } | {
 * recipeId } — exactly one of text/recipeId present, a non-empty string
 * when present; both, neither or wrong types are errors. Error fields are
 * prefixed 'value' ('value', 'value.text', 'value.recipeId').
 */
export const validateMealValue = (input: unknown): FieldError[] =>
  mealValueProblems(input).map((error) => ({
    field: error.field === '' ? 'value' : `value.${error.field}`,
    message: error.message,
  }))

const checkTags = (errors: FieldError[], value: unknown): void => {
  if (value === undefined) return
  if (!Array.isArray(value)) {
    errors.push({ field: 'tags', message: 'must be an array of strings' })
    return
  }
  if (value.length > TAGS_MAX) {
    errors.push({
      field: 'tags',
      message: `must have at most ${TAGS_MAX} entries`,
    })
  }
  value.forEach((tag, index) => {
    // Untrimmed/empty strings pass — normaliseTags cleans them (Task 0.3).
    checkString(errors, `tags[${index}]`, tag, {
      required: false,
      max: TAG_MAX,
      allowNull: false,
    })
  })
}

// Ingredients and steps share the [{id, text, enabled}] line shape
// (spec §5.2/§7.2; the plan names one line type, IngredientLine).
const checkLines = (
  errors: FieldError[],
  field: string,
  value: unknown,
): void => {
  if (value === undefined) return
  if (!Array.isArray(value)) {
    errors.push({ field, message: 'must be an array of lines' })
    return
  }
  if (value.length > LINES_MAX) {
    errors.push({
      field,
      message: `must have at most ${LINES_MAX} lines`,
    })
  }
  value.forEach((line, index) => {
    const path = `${field}[${index}]`
    if (!isRecord(line)) {
      errors.push({ field: path, message: 'must be an object' })
      return
    }
    checkString(errors, `${path}.id`, line.id, {
      required: true,
      max: ID_MAX,
      allowNull: false,
    })
    checkString(errors, `${path}.text`, line.text, {
      required: true,
      max: LINE_TEXT_MAX,
      allowNull: false,
    })
    if (line.enabled === undefined) {
      errors.push({ field: `${path}.enabled`, message: 'is required' })
    } else if (typeof line.enabled !== 'boolean') {
      errors.push({ field: `${path}.enabled`, message: 'must be a boolean' })
    }
  })
}

/**
 * Validates a recipe write payload (spec §7.3: POST {name}; PUT full
 * replace from the edit form). name is required; every other field is
 * validated when present. persons/timeMinutes stay text (spec §7.2);
 * notes/source/persons/timeMinutes accept null.
 */
export const validateRecipe = (input: unknown): FieldError[] => {
  if (!isRecord(input)) {
    return [{ field: '$', message: 'must be an object' }]
  }
  const errors: FieldError[] = []
  checkString(errors, 'name', input.name, {
    required: true,
    max: NAME_MAX,
    allowNull: false,
  })
  checkString(errors, 'persons', input.persons, {
    required: false,
    max: PERSONS_MAX,
    allowNull: true,
  })
  checkString(errors, 'timeMinutes', input.timeMinutes, {
    required: false,
    max: TIME_MINUTES_MAX,
    allowNull: true,
  })
  checkString(errors, 'notes', input.notes, {
    required: false,
    max: NOTES_MAX,
    allowNull: true,
  })
  checkString(errors, 'source', input.source, {
    required: false,
    max: SOURCE_MAX,
    allowNull: true,
  })
  checkTags(errors, input.tags)
  checkLines(errors, 'ingredients', input.ingredients)
  checkLines(errors, 'steps', input.steps)
  return errors
}

const checkDays = (errors: FieldError[], value: unknown): void => {
  if (value === undefined) return
  if (!Array.isArray(value)) {
    errors.push({ field: 'days', message: 'must be an array of days' })
    return
  }
  value.forEach((day, index) => {
    const path = `days[${index}]`
    if (!isRecord(day)) {
      errors.push({ field: path, message: 'must be an object' })
      return
    }
    checkString(errors, `${path}.id`, day.id, {
      required: true,
      max: ID_MAX,
      allowNull: false,
    })
    for (const slot of ['breakfast', 'lunch', 'dinner'] as const) {
      // A missing slot is an error, not an implicit null — the domain type
      // (Day) requires all three keys, null for an empty slot.
      if (day[slot] === undefined) {
        errors.push({
          field: `${path}.${slot}`,
          message: 'is required (use null for an empty slot)',
        })
        continue
      }
      for (const problem of mealValueProblems(day[slot])) {
        errors.push({
          field:
            problem.field === ''
              ? `${path}.${slot}`
              : `${path}.${slot}.${problem.field}`,
          message: problem.message,
        })
      }
    }
  })
}

/** Options for validateMealPlan (ruling R-1.2-1). */
export interface ValidateMealPlanOptions {
  /**
   * false (default): full mode — serves POST /api/meal-plans {name}.
   * true: partial mode — serves PATCH /api/meal-plans/:id {name?, startDate?}.
   */
  partial?: boolean
}

// Full-mode name rule, shared by both modes: a PRESENT name is validated
// identically in partial mode (required: true also gives the non-empty
// check for present values; the undefined branch never fires there).
const MEAL_PLAN_NAME_RULE: StringRule = {
  required: true,
  max: NAME_MAX,
  allowNull: false,
}

/**
 * Validates a meal-plan write payload in one of two modes (ruling R-1.2-1,
 * rev-t12): both modes validate startDate and days identically.
 * - Full mode (default; options omitted or partial: false) serves
 *   POST /api/meal-plans {name}: name is REQUIRED. startDate accepts null
 *   (ruling R-1.1-1) and otherwise must match the YYYY-MM-DD shape.
 * - Partial mode (partial: true) serves PATCH /api/meal-plans/:id
 *   {name?, startDate?}: name and startDate are BOTH optional, but at
 *   least one must be present — if neither is, a single error at field
 *   '$' is returned. Each present field is validated exactly as in full
 *   mode (same types, limits, shape checks; a present name is still
 *   non-empty, a present startDate still shape-checked).
 * days are validated when present, identically in both modes (defensive;
 * no §7.3 endpoint sends days in a write body, and each day's meals go
 * through the same meal-value rules).
 */
export const validateMealPlan = (
  input: unknown,
  options?: ValidateMealPlanOptions,
): FieldError[] => {
  if (!isRecord(input)) {
    return [{ field: '$', message: 'must be an object' }]
  }
  const errors: FieldError[] = []
  if (options?.partial === true) {
    if (input.name === undefined && input.startDate === undefined) {
      return [
        {
          field: '$',
          message: 'at least one of name, startDate is required',
        },
      ]
    }
    if (input.name !== undefined) {
      checkString(errors, 'name', input.name, MEAL_PLAN_NAME_RULE)
    }
  } else {
    checkString(errors, 'name', input.name, MEAL_PLAN_NAME_RULE)
  }
  if (input.startDate !== undefined && input.startDate !== null) {
    if (typeof input.startDate !== 'string') {
      errors.push({
        field: 'startDate',
        message: 'must be a YYYY-MM-DD string or null',
      })
    } else if (!DATE_SHAPE.test(input.startDate)) {
      errors.push({
        field: 'startDate',
        message: 'must match YYYY-MM-DD or be null',
      })
    } else if (!isCalendarDate(input.startDate)) {
      // Shape-valid but impossible (2026-02-30, 2026-13-01): reject at the
      // boundary with a field error (final-review finding C2) — storing it
      // would silently roll over in every downstream date computation.
      errors.push({
        field: 'startDate',
        message: 'is not a real calendar date (YYYY-MM-DD)',
      })
    }
  }
  checkDays(errors, input.days)
  return errors
}

/**
 * Validates a shopping-item write payload (spec §7.3: POST {text};
 * PATCH {text}). text is required, non-empty, at most 500 chars.
 */
export const validateShoppingItem = (input: unknown): FieldError[] => {
  if (!isRecord(input)) {
    return [{ field: '$', message: 'must be an object' }]
  }
  const errors: FieldError[] = []
  checkString(errors, 'text', input.text, {
    required: true,
    max: SHOPPING_TEXT_MAX,
    allowNull: false,
  })
  return errors
}
