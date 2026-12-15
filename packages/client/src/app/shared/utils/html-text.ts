/**
 * Strip HTML tags from a Quill-produced description so it can be shown in
 * plain-text contexts (task card preview, calendar sync). Also decodes the
 * handful of entities Quill emits (`&nbsp;`, `&amp;`, `&lt;`, `&gt;`, `&quot;`,
 * `&#39;`) and collapses runs of whitespace so multiline block markup renders
 * as a single readable line.
 *
 * DOM-free by design so it can run under jsdom during tests and in any future
 * SSR/worker context without hitting `document`. The regex approach is safe for
 * text-only extraction — we never inject the result back as HTML.
 */
export function stripHtml(value: string | null | undefined): string {
  if (!value) return '';
  const withoutTags = value.replace(/<[^>]*>/g, ' ');
  const decoded = withoutTags
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
  return decoded.replace(/\s+/g, ' ').trim();
}

/** Block tags, and `<br>`: a space beside one starts or ends a line of text. */
const LINE_EDGE_TAG = /^<\/?(?:p|h[1-6]|li|ol|ul|pre|blockquote|div|br)\b/i;
const NBSP = '&nbsp;';
const NBSP_RUN = /(?:&nbsp;)+/g;

/**
 * Quill's `getSemanticHTML` writes every space in the text as `&nbsp;`. This
 * puts back a plain space wherever one sits alone between two words, so the
 * stored HTML reads and wraps like ordinary text wherever it ends up.
 *
 * It keeps `&nbsp;` where a plain space would be lost: in a run of two or more
 * spaces, and at the start or end of a line. Browsers collapse plain spaces in
 * those places, and so does Quill when it loads the description back into the
 * editor, so keeping `&nbsp;` there preserves spaces someone typed on purpose.
 */
export function toRegularSpaces(html: string): string {
  // Splitting on a capturing group keeps the tags, at the odd indexes.
  const parts = html.split(/(<[^>]*>)/);
  return parts
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part.replace(NBSP_RUN, (run: string, offset: number) =>
            run === NBSP &&
            isWordBeside(parts, index, -1, part.slice(0, offset)) &&
            isWordBeside(parts, index, 1, part.slice(offset + run.length))
              ? ' '
              : run,
          ),
    )
    .join('');
}

/**
 * Whether the nearest text on one side of a space, looking past inline tags
 * such as `<strong>`, is a word rather than another space or a line's edge.
 * `adjacent` is the rest of the space's own text on that side.
 */
function isWordBeside(
  parts: readonly string[],
  index: number,
  step: 1 | -1,
  adjacent: string,
): boolean {
  let text = adjacent;
  let i = index;
  while (!text) {
    i += step;
    const part = parts[i];
    if (part === undefined || (i % 2 === 1 && LINE_EDGE_TAG.test(part))) return false;
    if (i % 2 === 0) text = part;
  }
  const space = step === -1 ? /(?:&nbsp;|\s)$/ : /^(?:&nbsp;|\s)/;
  return !space.test(text);
}
