import { normaliseTags } from '@rm5k/shared/normalise'

// The shared client form helpers (controller-carried item: client forms
// trim before sending). The server's boundary trim policy rejects required
// strings that are empty after trimming but stores untrimmed non-empty
// values as sent, so the trimmed-storage invariant rests on the clients —
// every form sends these helpers' output, never the raw input.

/**
 * Trims a form value; an optional field that is empty after trimming
 * becomes null (the API's "absent" for persons/timeMinutes/notes/source).
 */
export const trimmedOrNull = (value: string): string | null => {
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

/**
 * The space-separated tags input of the edit form, normalised per
 * spec §12 (trimmed, deduped, empties dropped) via the shared normaliseTags.
 */
export const parseTagsInput = (value: string): string[] =>
  normaliseTags(value.split(' '))
