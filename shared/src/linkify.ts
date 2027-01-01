import { splitUrls } from './string.ts'
import type { SplitUrlPart } from './string.ts'

// Domain-facing URL splitting (spec §6/§8.3: "linkify" is a named shared/
// concern; spec §5.3 linkifies notes, source and meal free text).
//
// The behaviour is ported from legacy splitUrls (src/util/string.jsx), which
// lives in string.ts as the behaviour spec of record together with its ported
// legacy test cases (string.test.ts). This module gives shared/ consumers the
// domain name linkifySplit named in the plan; it delegates rather than
// duplicating the splitting logic.

/** One part of linkified text: a plain-text run or a URL. */
export type LinkifyPart = SplitUrlPart

/**
 * Splits free text into parts, pulling out http/https URLs and preserving the
 * surrounding text. Legacy quirks preserved (see string.ts): only http/https
 * match, and trailing punctuation is swallowed into the URL.
 */
export const linkifySplit = (text: string): LinkifyPart[] => splitUrls(text)
