// Port of the pure parts of src/util/string.jsx — the legacy code is the
// behaviour spec of record. The React `linkifyText` helper stays client-side;
// the domain-facing name for URL splitting is linkifySplit in linkify.ts.

/**
 * Port of capitalise. Legacy used the deprecated substr; slice is identical
 * for these arguments.
 */
export const capitalise = (s: string): string =>
  s.slice(0, 1).toUpperCase() + s.slice(1)

/** One part of split text: a plain-text run or a URL. */
export interface SplitUrlPart {
  text: string
  isUrl: boolean
}

// Legacy pattern, preserved exactly: http/https only, and [^\s]+ swallows
// trailing punctuation into the URL.
const urlPattern = /(https?:\/\/[^\s]+)/g

/**
 * Port of splitUrls: splits text on URLs (http/https), keeping the surrounding
 * text. Empty parts are dropped unless the whole text is empty.
 */
export const splitUrls = (text: string): SplitUrlPart[] =>
  text
    .split(urlPattern)
    .filter((part) => part !== '' || text === '')
    .map((part) => ({
      text: part,
      isUrl: part.match(urlPattern) !== null,
    }))
