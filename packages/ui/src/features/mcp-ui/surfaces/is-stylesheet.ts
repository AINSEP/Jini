const AT_RULE = /^@(?:charset|container|font-face|import|keyframes|layer|media|namespace|page|property|supports)\b/i;
const SELECTOR_TOKEN = /^(?:[>+~]|from|to|\d+(?:\.\d+)?%|\*\S*|(?:html|body|div|span|h[1-6]|a|p|ul|ol|li|table|thead|tbody|tr|td|th|img|button|input|label|select|textarea|form|nav|header|footer|main|section|article|aside|pre|code|strong|em|svg|path|hr|blockquote|figure|video)(?:[.#:[]\S*)?|[.#:&[][\w:.([\]*-]\S*)$/i;
const DECLARATION = /^(?:--[\w-]+|-?[a-z][\w-]*)\s*:/i;

/** Brackets and parentheses may hold spaces, so their contents are dropped before counting words. */
function words({ segment }: { segment: string }, _options = {}): string[] {
  return segment.replace(/\[[^[\]]*\]/g, '[]').replace(/\([^()]*\)/g, '()').split(/[\s,]+/).filter(Boolean);
}

function isPrelude({ segment }: { segment: string }, _options = {}): boolean {
  const tokens = words({ segment });
  if (segment.startsWith('@')) return AT_RULE.test(segment) && tokens.length <= 6 && !/[.!?](?:\s|$)/.test(segment);
  return tokens.length > 0 && tokens.every((token) => SELECTOR_TOKEN.test(token));
}

type Scan = { depth: number; declarations: number };

/** Checks the text that ends at one brace or semicolon; false means it is not stylesheet syntax. */
function step({ segment, end, scan }: { segment: string; end: string; scan: Scan }, _options = {}): boolean {
  if (end === '{') {
    scan.depth += 1;
    return isPrelude({ segment });
  }
  if (scan.depth === 0) return end === ';' && AT_RULE.test(segment);
  if (end === '}') scan.depth -= 1;
  if (segment === '') return true;
  scan.declarations += 1;
  return DECLARATION.test(segment);
}

/** True only when the whole text is CSS rules. Anything doubtful is false, so it is shown as text.
 * One split and one pass, because the text comes from a model and may be crafted to stall a matcher.
 * @complexity O(n). */
export function isStylesheet({ value }: { value: string }, _options = {}): boolean {
  const parts = value.split(/([{};])/);
  const scan: Scan = { depth: 0, declarations: 0 };
  for (let index = 1; index < parts.length; index += 2) {
    if (!step({ segment: parts[index - 1]!.trim(), end: parts[index]!, scan })) return false;
  }
  return scan.depth === 0 && scan.declarations > 0 && parts[parts.length - 1]!.trim() === '';
}
