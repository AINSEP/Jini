/**
 * Keep all constants inside this function. The page has no module scope and
 * must also mask short fragments that would fail a full credential shape.
 */
export function redactPageMessage({ text, limit }: { text: string; limit: number }): string {
  // A malformed budget must never disable truncation through slice coercion.
  if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('Invalid page message limit');
  // Thrown values may have hostile conversion hooks.
  if (typeof text !== 'string' || limit === 0) return '';

  const bounded = text.slice(0, 4096).replace(/[\uD800-\uDBFF]$/, '');
  const quote = /["'\x60]/.source;
  // Backslash escapes consume the next character, including a line break.
  // Without a closing quote the entire remaining input belongs to the value.
  const quoted = /(["'\x60])(?:\\[\s\S]|(?!\1)[^\\])*(?:\1|\\?$)/.source;
  const location = /(?:(?<![\w+.-])[\w+.-]+:\/\/|(?:data|blob|file|mailto):|[a-z]:[\\/]|\\\\|\/)/.source;
  const label = /(?<![\w.-])(?:[\w.-]*?(?:password|passwd|pwd|secret|token|credentials?|key|signature|passphrase|auth)|sig|session_?id|session(?=\\?["'\x60]))/.source;
  // JS whitespace already covers tab through carriage return.
  const gap = /[\s\x00-\x08\x0e-\x1f\x7f-\x9f]/.source;
  const labelQuote = /(?:\\?["'\x60])?/.source;
  const separator = gap + '*[:=]' + gap + '*';
  const assignment = labelQuote + label + labelQuote + separator;
  // A bare session label can introduce prose. Keep this token shape in sync with
  // the shared secret-only rules while keeping the page script self-contained.
  const sessionToken = /(?:\\?["'\x60])?(?=[a-z\d._+/~-]*[a-z])(?=[a-z\d._+/~-]*\d)[a-z\d._+/~-]{16,}={0,2}(?:[\s"'\\&,;}\])\x60]|$)/.source;
  const bareSession = /(?<![\w.-])session/.source + separator + '(?=' + sessionToken + ')';
  // Data URLs and headers can contain multiple spaced parameters, even on continuation lines.
  const remainder = /\bdata:|(?:(?:proxy-)?authorization|(?:set-)?cookie)["'\x60]?\s*[:=]|-----BEGIN [A-Z ]*PRIVATE KEY-----/.source;
  const scheme = /\b(?:bearer|basic|token)\s+/.source;
  // Short prefixes matter because the input cap can cut through a key.
  const keyPrefix = /sk-|[sr]k_(?:live|test)_|whsec_/.source;
  const tokenPrefix = /gh[pousr]_|github_pat_|npm_|xox[baprs]-|A[KS]IA|AIza|fm2_|eyJ|ya29\.|SG\.|AQ\.|glpat-|hf_/.source;
  // Underscores delimit fields, and encoded separators can end in a letter or digit.
  const prefixBoundary = /(?:(?<![a-z0-9])|(?<=\\(?:[0bfnrtv]|x[\da-f]{2}|u[\da-f]{4})|%[\da-f]{2}))/.source;
  // A bare value may run into the next label (token=a,password= ...).
  // Follow its separator across whitespace so the value cannot escape.
  const continuation = /(?<=[:=])\s+|(?<!\s)\s+(?=[:=])/.source;
  const tail = '(?:' + remainder + ')[\\s\\S]*';
  const value = '(?:' + [tail, quoted, continuation, scheme, /[^\s"'\x60]/.source].join('|') + ')+';
  // Match once, left to right. Replacing a nested URL first could swallow
  // the closing delimiter of a credential or expose a later parameter.
  const start = '(?=(?<![\\w.])' + location + '|' + quote + location + '|' + prefixBoundary + '(?:' + keyPrefix + '|' + tokenPrefix + '))';
  const sensitive = new RegExp([
    tail,
    '(?:' + assignment + '|' + bareSession + '|' + scheme + '|' + start + ')' + value,
  ].join('|'), 'gi');
  return bounded.replace(sensitive, '[REDACTED]')
    .replace(new RegExp(gap + '+', 'g'), ' ')
    .trim()
    .slice(0, Math.min(limit, 4096))
    .replace(/[\uD800-\uDBFF]$/, '');
}

/** Embed only this expression in trusted script. Pass messages as data and re-redact on receipt. */
export function pageMessageRedactorSource(): string {
  return '(' + redactPageMessage.toString() + ')';
}
