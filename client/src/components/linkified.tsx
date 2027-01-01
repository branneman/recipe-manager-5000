import { linkifySplit } from '@rm5k/shared/linkify'

// Free text with its http/https URLs rendered as real links (spec §5.3:
// notes, source and meal free text are linkified). The splitting is the
// shared linkifySplit; newlines are left to CSS (white-space: pre-wrap on
// the container) rather than <br> injection — no dangerouslySetInnerHTML.

export const Linkified = (props: { readonly text: string }) => (
  <>
    {linkifySplit(props.text).map((part, index) =>
      part.isUrl ? (
        <a key={index} href={part.text} target="_blank" rel="noopener">
          {part.text}
        </a>
      ) : (
        part.text
      ),
    )}
  </>
)
