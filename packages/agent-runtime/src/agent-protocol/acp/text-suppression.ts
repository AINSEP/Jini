/** ACP tag policies for the shared streaming suppressor. */
import { createTaggedTextSuppressor } from './tagged-text-suppression.js';
import type { ArtifactTextSuppressor } from './tagged-text-suppression.js';

const ARTIFACT_OPEN_RE = /<\s*(?:(?:\|\s*)?DSML[\s,]+)?artifact\b[^>]*>/i;
// The three closing spellings, tried in this order: `</artifact>`, `</|DSML>` (slash first),
// and `<|/DSML|>` (pipe first, optional trailing pipe). Whitespace may separate every token.
const DSML_ARTIFACT_CLOSE_RE = new RegExp([
  /<\/artifact>/,
  /<\/\s*(?:\|\s*)?DSML\s*>/,
  /<\s*(?:\|\s*)?\/\s*DSML\s*(?:\|\s*)?>/,
].map((spelling) => spelling.source).join('|'), 'i');
const ARTIFACT_OPEN_CANONICALS = ['dsmlartifact', 'artifact'];
const ARTIFACT_CLOSE_CANONICALS = ['artifact', 'dsml'];
// Require tag syntax so comparison prose such as `x < tool_call.count && y > 0` stays visible.
const TOOL_CALL_OPEN_RE = /(?:<tool_call(?=[\s/>])[^>&\r\n]*>|<edit[ \t]*>)/i;
const TOOL_CALL_CLOSE_RE = /(?:<\/\s*tool_call\s*>|<\/\s*edit\s*>)/i;
const TOOL_CALL_CANONICALS = ['toolcall', 'edit'];
/**
 * Creates a suppressor that strips `<artifact>...</artifact>` and
 * `<|DSML artifact|>...<|/DSML|>` blocks from streamed agent text.
 */
export function createDsmlArtifactTextSuppressor(): ArtifactTextSuppressor {
  return createTaggedTextSuppressor({
    openRe: ARTIFACT_OPEN_RE,
    closeRe: DSML_ARTIFACT_CLOSE_RE,
    isPossibleOpen: ({ text }) => isPossibleTag({ text, remove: /[<|,\s]/g, canonicals: ARTIFACT_OPEN_CANONICALS }),
    isPossibleClose: ({ text }) => isPossibleTag({ text, remove: /[<|/\s]/g, canonicals: ARTIFACT_CLOSE_CANONICALS }),
  });
}

/**
 * Creates a suppressor that strips `<tool_call>...</tool_call>` and
 * `<edit>...</edit>` blocks from streamed agent text.
 */
export function createToolCallTextSuppressor(): ArtifactTextSuppressor {
  return createTaggedTextSuppressor({
    openRe: TOOL_CALL_OPEN_RE,
    closeRe: TOOL_CALL_CLOSE_RE,
    isPossibleOpen: ({ text }) => isPossibleTag({ text, remove: /[<|,\s_-]/g, canonicals: TOOL_CALL_CANONICALS }),
    isPossibleClose: ({ text }) => isPossibleTag({ text, remove: /[<|/\s_-]/g, canonicals: TOOL_CALL_CANONICALS }),
  });
}

/** A partial tag matches either side of a canonical prefix. Each policy supplies
 * its exact punctuation rules; a bare `<` compacts to the empty prefix, which
 * matches every canonical in these non-empty policy lists. */
function isPossibleTag({ text, remove, canonicals }: {
  text: string; remove: RegExp; canonicals: readonly string[];
}, _optional: Record<string, never> = {}): boolean {
  if (!text.startsWith('<') || text.includes('>')) return false;
  const compact = text.toLowerCase().replace(remove, '');
  return canonicals.some((canonical) => canonical.startsWith(compact) || compact.startsWith(canonical));
}
