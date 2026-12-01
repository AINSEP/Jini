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
const DSML_OPEN_CANONICAL = 'dsmlartifact';
const ARTIFACT_OPEN_CANONICAL = 'artifact';
const ARTIFACT_CLOSE_CANONICALS = ['artifact', 'dsml'];
// Require tag syntax so comparison prose such as `x < tool_call.count && y > 0` stays visible.
const TOOL_CALL_OPEN_RE = /(?:<tool_call(?=[\s/>])[^>&\r\n]*>|<edit[ \t]*>)/i;
const TOOL_CALL_CLOSE_RE = /(?:<\/\s*tool_call\s*>|<\/\s*edit\s*>)/i;
const TOOL_CALL_OPEN_CANONICALS = ['toolcall', 'edit'];
const TOOL_CALL_CLOSE_CANONICALS = ['toolcall', 'edit'];
/**
 * Creates a suppressor that strips `<artifact>...</artifact>` and
 * `<|DSML artifact|>...<|/DSML|>` blocks from streamed agent text.
 */
export function createDsmlArtifactTextSuppressor(): ArtifactTextSuppressor {
  return createTaggedTextSuppressor({
    openRe: ARTIFACT_OPEN_RE,
    closeRe: DSML_ARTIFACT_CLOSE_RE,
    isPossibleOpen: isPossibleDsmlArtifactOpen,
    isPossibleClose: isPossibleArtifactClose,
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
    isPossibleOpen: isPossibleToolCallOpen,
    isPossibleClose: isPossibleToolCallClose,
  });
}

/**
 * Returns `true` when `text` is a `<`-prefixed, not-yet-closed fragment that
 * could still grow into a DSML-artifact or plain-artifact opening tag.
 *
 * @internal
 */
function isPossibleDsmlArtifactOpen({ text }: { text: string }): boolean {
  if (!text.startsWith('<') || text.includes('>')) return false;
  const compact = text.toLowerCase().replace(/[<|,\s]/g, '');
  // An empty `compact` (a bare `<`) is a prefix of every canonical form, so it matches too.
  return [DSML_OPEN_CANONICAL, ARTIFACT_OPEN_CANONICAL].some(
    (canonical) => canonical.startsWith(compact) || compact.startsWith(canonical),
  );
}

/**
 * Returns `true` when `text` is a `<`-prefixed, not-yet-closed fragment that
 * could still grow into an artifact/DSML closing tag.
 *
 * @internal
 */
function isPossibleArtifactClose({ text }: { text: string }): boolean {
  if (!text.startsWith('<') || text.includes('>')) return false;
  const compact = text.toLowerCase().replace(/[<|/\s]/g, '');
  return compact.length === 0 ||
    ARTIFACT_CLOSE_CANONICALS.some((canonical) =>
      canonical.startsWith(compact) || compact.startsWith(canonical),
    );
}

/**
 * Returns `true` when `text` is a `<`-prefixed, not-yet-closed fragment that
 * could still grow into a `tool_call`/`edit` opening tag.
 *
 * @internal
 */
function isPossibleToolCallOpen({ text }: { text: string }): boolean {
  if (!text.startsWith('<') || text.includes('>')) return false;
  const compact = text.toLowerCase().replace(/[<|,\s_-]/g, '');
  return compact.length === 0 ||
    TOOL_CALL_OPEN_CANONICALS.some((canonical) =>
      canonical.startsWith(compact) || compact.startsWith(canonical),
    );
}

/**
 * Returns `true` when `text` is a `<`-prefixed, not-yet-closed fragment that
 * could still grow into a `tool_call`/`edit` closing tag.
 *
 * @internal
 */
function isPossibleToolCallClose({ text }: { text: string }): boolean {
  if (!text.startsWith('<') || text.includes('>')) return false;
  const compact = text.toLowerCase().replace(/[<|/\s_-]/g, '');
  return compact.length === 0 ||
    TOOL_CALL_CLOSE_CANONICALS.some((canonical) =>
      canonical.startsWith(compact) || compact.startsWith(canonical),
    );
}
