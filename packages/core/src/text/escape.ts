/**
 * @file Pure text escapers for HTML, XML and literal regular-expression fragments.
 * A leaf module with NO imports, on purpose: the old copies lived inside `render.ts`, `form-render.ts` and `static-render.ts` and were duplicated rather than
 * shared because importing them would have closed a runtime import cycle. A module that imports
 * nothing can be imported from anywhere.
 *
 * `&` is replaced first: it is the escape character for every entity after it, so replacing any
 * other character first would double-escape the `&` that replacement introduced. The apostrophe
 * becomes the numeric `&#39;` in HTML, because `&apos;` is undefined in HTML4/XHTML1.
 *
 * The ordering above describes the old replacement chains. The current single pass visits only
 * original characters and leaves the ampersands in replacement entities alone.
 */

/** Exactly the characters {@link SPECIAL} can match, so every match has an entity in both tables. */
type SpecialChar = "&" | "<" | ">" | '"' | "'";
const HTML_ENTITIES: Readonly<Record<SpecialChar, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const XML_ENTITIES: Readonly<Record<SpecialChar, string>> = { ...HTML_ENTITIES, "'": "&apos;" };
const SPECIAL = /[&<>"']/g;

export interface EscapeMarkupOptions {
  /** Omit to escape both quotes. Text preserves both quotes, and attribute escapes only double quotes. */
  context?: "text" | "attribute";
  /** Omit for named entities with the legacy HTML apostrophe spelling. */
  entities?: "named" | "decimal";
}

const CONTEXT_SPECIAL = {
  text: /[&<>]/g,
  attribute: /[&<>"]/g,
};

function escapeMarkup(
  text: string,
  namedEntities: Readonly<Record<SpecialChar, string>>,
  { context, entities }: EscapeMarkupOptions,
): string {
  // Omitted context retains the legacy behavior of escaping both quotes.
  const special = context === undefined ? SPECIAL : CONTEXT_SPECIAL[context];
  // Entity style only changes the spelling of characters selected by the context.
  if (entities === "decimal") return text.replace(special, (char) => `&#${char.charCodeAt(0)};`);

  return text.replace(special, (char) => namedEntities[char as SpecialChar]);
}

/** By default, escapes `& < > " '` for HTML text or a quoted attribute value. @complexity O(text length). */
export function escapeHtml({ text }: { text: string }, options: EscapeMarkupOptions = {}): string {
  return escapeMarkup(text, HTML_ENTITIES, options);
}

/** {@link escapeHtml} with the XML named entity `&apos;` for the apostrophe (sitemap and feed XML).
 *  @complexity O(text length). */
export function escapeXml({ text }: { text: string }, options: EscapeMarkupOptions = {}): string {
  return escapeMarkup(text, XML_ENTITIES, options);
}

/** Escapes regular-expression metacharacters so text is matched literally. @complexity O(text length). */
export function escapeRegExp({ text }: { text: string }): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
