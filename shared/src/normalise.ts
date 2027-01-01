// Normalisation rules from spec §12 (migration) and the RTDB quirks of
// spec §5.2. Pure functions; the phase-5 migration composes them.

/**
 * Normalises a tag list per spec §12: undefined entries dropped (RTDB quirk),
 * tags trimmed, deduped (first occurrence wins), empties removed. Not sorted —
 * sorting is allTags' job (tags.ts), not normalisation's.
 */
export const normaliseTags = (
  tags: readonly (string | undefined)[] | undefined,
): string[] => {
  if (tags === undefined) return []
  const trimmed = tags
    .filter((s): s is string => s !== undefined)
    .map((s) => s.trim())
  return [...new Set(trimmed)].filter((s) => s !== '')
}

/**
 * Converts an RTDB array-as-object into a real array (spec §5.2/§12): numeric
 * keys in numeric order, holes dropped. Real arrays pass through (copied);
 * undefined/null become []. Non-numeric keys mean the value is not an
 * array-as-object (e.g. a uuid-keyed map like meal-plan days) — failed loudly
 * rather than silently misread.
 */
export const rtdbArrayToArray = <T>(
  value: readonly T[] | Record<string, T> | undefined | null,
): T[] => {
  if (value === undefined || value === null) return []
  // Array.isArray narrows to any[], so both branches assert their shape.
  if (Array.isArray(value)) return [...(value as readonly T[])]

  // Array.isArray cannot narrow a readonly array out of the union, so the
  // remaining branch is asserted to the record shape.
  const record = value as Record<string, T>
  const keys = Object.keys(record)
  for (const key of keys) {
    if (!/^\d+$/.test(key)) {
      throw new Error(
        `rtdbArrayToArray: non-numeric key ${JSON.stringify(key)} — not an RTDB array-as-object`,
      )
    }
  }

  return keys.sort((a, b) => Number(a) - Number(b)).map((key) => record[key])
}
