/**
 * @file A small, dependency-free HTML pretty-printer for editable source boxes.
 *
 * The formatted text can be saved, so the added whitespace must never change what is drawn:
 *
 * - It only adds a line break and indent between two tags with nothing between them, when the
 *   browser ignores whitespace there: between block-level tags ({@link BLOCK_ELEMENTS}), or between
 *   SVG shapes ({@link SVG_ELEMENTS}). A stylesheet that makes a block tag inline, or keeps its
 *   whitespace, is the one exception.
 * - It never touches text, inline tags, the inside of an SVG `<text>`, or the body of `<pre>`,
 *   `<script>`, `<style>` and `<textarea>` ({@link RAW_TEXT_ELEMENTS}).
 * - It leaves existing whitespace between tags alone, so readable markup stays as it is.
 *
 * @complexity O(n) two passes over the input length (tokenize, then print) — no backtracking, no
 * recursive descent, no DOM construction.
 */

/** Tags whose content the browser (and this formatter) treats as opaque: reformatting inside one of
 *  these could change literal, meaningful whitespace (`<pre>`/`<textarea>`) or corrupt embedded
 *  code (`<script>`/`<style>`) that happens to contain characters this tokenizer would otherwise
 *  read as markup. Content between an opening and closing tag of these names is copied verbatim. */
const RAW_TEXT_ELEMENTS: ReadonlySet<string> = new Set(["script", "style", "pre", "textarea"]);

/** Void elements never have a closing tag or children — excluded from the open/close depth stack
 *  below (there is nothing to later pop). */
const VOID_ELEMENTS: ReadonlySet<string> = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
]);

/**
 * Ordinary block-level HTML tags. Whitespace-only text between two elements from this list is not
 * rendered by any layout mode (block, flex, grid) in a normal (non-overridden) stylesheet — see the
 * file header for why that specific property is what makes the insertion rule below safe.
 * Deliberately excludes inline-level and inline-with-fallback tags (`span`, `a`, `strong`, `em`,
 * `img`, `br`, `label`, `button`, …) — inserting whitespace next to one of those CAN become a
 * visible space once rendered, so this formatter never reformats around them at all.
 */
const BLOCK_ELEMENTS: ReadonlySet<string> = new Set([
  "html", "head", "body", "header", "footer", "nav", "main", "section", "article", "aside",
  "div", "p", "h1", "h2", "h3", "h4", "h5", "h6",
  "ul", "ol", "li", "dl", "dt", "dd",
  "table", "thead", "tbody", "tfoot", "tr", "td", "th", "caption", "colgroup",
  "form", "fieldset", "legend", "blockquote", "figure", "figcaption", "hr",
  "details", "summary", "address", "pre",
]);

/** SVG containers and shapes. SVG draws no whitespace outside `<text>`, so a break between two of
 *  these is invisible. `tspan`, `textPath` and `a` can sit inside `<text>` and are left out. */
const SVG_ELEMENTS: ReadonlySet<string> = new Set([
  "g", "defs", "symbol", "marker", "mask", "pattern", "clippath", "lineargradient", "radialgradient", "stop", "filter",
  "rect", "circle", "ellipse", "line", "path", "polyline", "polygon", "use", "image", "foreignobject",
]);

/** SVG tags with only one side where whitespace is ignored: inside `<svg>`, which itself sits in a
 *  line of text, and outside `<text>`, whose content is drawn. */
const SVG_EDGES: ReadonlyMap<string, "inside" | "outside"> = new Map([["svg", "inside"], ["text", "outside"]]);

const INDENT = "  ";

/** One tag boundary (open/close/self-close) or an opaque run of everything else (text, comments,
 *  doctype, and raw-text-element content) between tag boundaries. */
type Token =
  | { kind: "tag"; text: string; tagKind: "open" | "close" | "self-close"; name: string }
  | { kind: "other"; text: string };

/** Matches one complete HTML tag, attributes included, with attribute values allowed to contain
 *  `>` when quoted (`data-x="a > b"`) so such a value is never mistaken for the tag's own end. */
const ATTRIBUTE_VALUE = String.raw`(?:"[^"]*"|'[^']*'|[^\s"'=<>]+)`;
const ATTRIBUTE = String.raw`\s+[^\s"'=<>]+(?:\s*=\s*${ATTRIBUTE_VALUE})?`;
const TAG_PATTERN = new RegExp(String.raw`<\/?([a-zA-Z][a-zA-Z0-9:-]*)(?:${ATTRIBUTE})*\s*\/?>`, "y");

/**
 * Consumes an HTML comment (`<!-- ... -->`) starting at `i`, if there is one — one of four token
 * shapes {@link tokenizeHtml} recognizes at each position, split out to a top-level function (each
 * scored on its own, independent of `tokenizeHtml`'s) so the tokenizer's own loop reads as a flat
 * dispatch instead of a wall of nested `if`s. Pushes directly onto `tokens` (rather than returning a
 * token to push) so a raw-text element's second, content token — see {@link consumeTag} — can use the
 * exact same shape without the caller needing to know a helper produced one token or two.
 *
 * @returns The index to resume tokenizing from, or `null` if `i` isn't the start of a comment.
 */
function consumeComment({ html, i, length, tokens }: { html: string; i: number; length: number; tokens: Token[] }, _options = {}): number | null {
  if (!html.startsWith("<!--", i)) return null;
  const end = html.indexOf("-->", i + 4);
  const stop = end === -1 ? length : end + 3;
  tokens.push({ kind: "other", text: html.slice(i, stop) });
  return stop;
}

/** Consumes a `<!doctype ...>` declaration starting at `i`, if there is one — see {@link consumeComment}. */
function consumeDoctype({ html, i, length, tokens }: { html: string; i: number; length: number; tokens: Token[] }, _options = {}): number | null {
  if (html.slice(i, i + 9).toLowerCase() !== "<!doctype") return null;
  const end = html.indexOf(">", i);
  const stop = end === -1 ? length : end + 1;
  tokens.push({ kind: "other", text: html.slice(i, stop) });
  return stop;
}

/** Consumes a {@link RAW_TEXT_ELEMENTS} element's entire opaque body as a second token, immediately
 *  after its opening tag — split out of {@link consumeTag}, called only when that tag just opened one,
 *  so its content is never re-tokenized as markup (see the file header). */
function consumeRawTextBody({ html, next, length, name, tokens }: { html: string; next: number; length: number; name: string; tokens: Token[] }, _options = {}): number {
  const closeMatch = new RegExp(`</${name}\\s*>`, "i").exec(html.slice(next));
  const rawEnd = closeMatch ? next + closeMatch.index + closeMatch[0].length : length;
  tokens.push({ kind: "other", text: html.slice(next, rawEnd) });
  return rawEnd;
}

/**
 * Consumes one HTML tag starting at `i`, if there is one — see {@link consumeComment}. When the tag
 * just opened a {@link RAW_TEXT_ELEMENTS} member, delegates to {@link consumeRawTextBody} to also
 * consume that element's entire body as a second token in the same call, so the resume index this
 * returns already skips past both.
 */
function consumeTag({ html, i, length, tokens }: { html: string; i: number; length: number; tokens: Token[] }, _options = {}): number | null {
  if (html[i] !== "<") return null;
  TAG_PATTERN.lastIndex = i;
  const match = TAG_PATTERN.exec(html);
  if (!match) return null;

  const raw = match[0];
  // Group 1 always names the tag; closing syntax takes precedence over a trailing slash.
  const name = match[1]!.toLowerCase();
  const tagKind = raw.startsWith("</") ? "close" : raw.endsWith("/>") ? "self-close" : "open";
  tokens.push({ kind: "tag", text: raw, tagKind, name });
  const next = i + raw.length;

  if (tagKind === "open" && RAW_TEXT_ELEMENTS.has(name)) {
    return consumeRawTextBody({ html, next, length, name, tokens });
  }
  return next;
}

/** Consumes plain text (or an unmatched stray `<`, folded into the same run rather than looping
 *  forever on it) up to the next `<` — the fallback {@link tokenizeHtml} reaches when none of
 *  {@link consumeComment}/{@link consumeDoctype}/{@link consumeTag} claimed the current position, so
 *  unlike them this always succeeds and returns a plain index rather than `number | null`. */
function consumeText({ html, i, length, tokens }: { html: string; i: number; length: number; tokens: Token[] }, _options = {}): number {
  const next = html.indexOf("<", i + 1);
  const stop = next === -1 ? length : next;
  tokens.push({ kind: "other", text: html.slice(i, stop) });
  return stop;
}

/**
 * Splits raw HTML into a flat sequence of tag boundaries and opaque runs (text, comments, doctype,
 * and raw-text-element bodies). Not a real parser — no tree is built, no nesting is validated beyond
 * the simple open/close name stack {@link prettifyHtml} keeps for indentation — which is what keeps
 * this a single linear pass instead of a recursive-descent HTML parser.
 *
 * The loop itself is a flat dispatch across the four `consume*` helpers above, tried in order — each
 * returns the resume index on a match or `null` to fall through to the next. `consumeText` always
 * matches, so the chain always terminates.
 *
 * @param required.html Raw HTML, a full document or a fragment. Malformed input (an unmatched `<`, an
 * unclosed tag) degrades to treating the offending character as literal text rather than throwing —
 * this function must never fail on already-broken content.
 */
function tokenizeHtml({ html }: { html: string }, _options = {}): Token[] {
  const tokens: Token[] = [];
  const length = html.length;
  let i = 0;

  while (i < length) {
    i =
      consumeComment({ html, i, length, tokens }) ??
      consumeDoctype({ html, i, length, tokens }) ??
      consumeTag({ html, i, length, tokens }) ??
      consumeText({ html, i, length, tokens });
  }

  return tokens;
}

function rememberOpenBlock({ token, stack }: { token: Extract<Token, { kind: "tag" }>; stack: string[] }, _optional = {}): void {
  // A raw-text element's closing tag sits inside its copied body, so nothing would ever pop it.
  if (token.tagKind === "open" && !VOID_ELEMENTS.has(token.name) && !RAW_TEXT_ELEMENTS.has(token.name)) stack.push(token.name);
}

type Tag = Extract<Token, { kind: "tag" }>;

/** Whether the browser ignores whitespace on one side of a tag. */
function ignoresSpace({ tag, side }: { tag: Tag; side: "before" | "after" }): boolean {
  if (BLOCK_ELEMENTS.has(tag.name) || SVG_ELEMENTS.has(tag.name)) return true;
  const inside = tag.tagKind !== "self-close" && (tag.tagKind === "open") === (side === "after");
  return SVG_EDGES.get(tag.name) === (inside ? "inside" : "outside");
}

/** Whether a line break can go between two neighbouring tokens. An empty element stays on one line.
 *  An `<svg>` can start or end a line beside a block tag, but not beside text or another icon. */
function canBreak({ previous, token }: { previous: Token | undefined; token: Tag }): boolean {
  if (previous?.kind !== "tag" || (previous.tagKind === "open" && token.tagKind === "close")) return false;
  const before = ignoresSpace({ tag: previous, side: "after" }) || (previous.name === "svg" && BLOCK_ELEMENTS.has(token.name));
  const after = ignoresSpace({ tag: token, side: "before" }) || (token.name === "svg" && BLOCK_ELEMENTS.has(previous.name));
  return before && after;
}

/** Whether a tag adds a level of indentation. */
function nests({ tag }: { tag: Tag }): boolean {
  return BLOCK_ELEMENTS.has(tag.name) || SVG_ELEMENTS.has(tag.name) || SVG_EDGES.has(tag.name);
}

/**
 * Pretty-prints HTML for display or editing: indents nested block and SVG
 * elements onto their own lines, tree-style, without touching any text content, inline markup, or
 * `<pre>`/`<script>`/`<style>`/`<textarea>` bodies. See the file header for the exact safety rule
 * and why the result can be saved.
 *
 * Idempotent: running it twice produces the same output as running it once (no zero-gap boundaries
 * remain after the first pass, since every insertion point it would touch is filled).
 *
 * @param required.html Raw HTML, a full document or a fragment. `""` returns `""`.
 * @returns The same markup with added structural whitespace only.
 */
export function prettifyHtml({ html }: { html: string }, _options = {}): string {
  if (html === "") return html;

  const tokens = tokenizeHtml({ html });
  const stack: string[] = [];
  let out = "";

  for (const [idx, token] of tokens.entries()) {
    if (token.kind !== "tag" || !nests({ tag: token })) { out += token.text; continue; }

    // Mirrors `prettifyCss`'s `}` handling: a closing tag renders at its PARENT's depth, so the
    // stack pops (and depth drops) before this token's own indent is computed below.
    if (token.tagKind === "close" && stack[stack.length - 1] === token.name) {
      stack.pop();
    }

    if (canBreak({ previous: tokens[idx - 1], token })) {
      out += "\n" + INDENT.repeat(stack.length);
    }

    out += token.text;

    rememberOpenBlock({ token, stack });
  }

  return out;
}
