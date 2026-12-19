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
  const location = /(?:[a-z][\w+.-]*:\/\/|(?:data|blob|file|mailto):|[a-z]:[\\/]|\\\\|\/)/.source;
  const label = /(?<![\w.-])(?:[\w.-]*?(?:password|passwd|pwd|secret|token|credentials?|key|signature|passphrase|auth)|sig)/.source;
  const assignment = quote + '?' + label + quote + '?' + /[\s\u0000-\u001f\u007f-\u009f]*[:=][\s\u0000-\u001f\u007f-\u009f]*/.source;
  // Data URLs and headers can contain multiple spaced parameters, even on continuation lines.
  const remainder = /\bdata:|(?:(?:proxy-)?authorization|(?:set-)?cookie)["'\x60]?\s*[:=]|-----BEGIN [A-Z ]*PRIVATE KEY-----/.source;
  const scheme = /\b(?:bearer|basic|token)\s+/.source;
  const provider = /(?:sk-|[sr]k_(?:live|test)_|whsec_|gh[pousr]_|github_pat_|npm_|xox[baprs]-|AKIA|ASIA|AIza|fm2_|eyJ|ya29\.|SG\.|AQ\.|glpat-|hf_)/.source;
  // A bare value may run into the next label (token=a,password= ...).
  // Follow its separator across whitespace so the value cannot escape.
  const continuation = /(?<=[:=])\s+|\s+(?=[:=])/.source;
  const tail = '(?:' + remainder + ')[\\s\\S]*';
  const value = '(?:' + [tail, quoted, continuation, scheme, /[^\s"'\x60]/.source].join('|') + ')+';
  // Match once, left to right. Replacing a nested URL first could swallow
  // the closing delimiter of a credential or expose a later parameter.
  const start = '(?=(?<![\\w.])' + location + '|' + quote + location + '|' + provider + ')';
  const sensitive = new RegExp([
    tail,
    '(?:' + assignment + '|' + scheme + '|' + start + ')' + value,
  ].join('|'), 'gi');
  return bounded.replace(sensitive, '[REDACTED]')
    .replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .trim()
    .slice(0, Math.min(limit, 4096))
    .replace(/[\uD800-\uDBFF]$/, '');
}

/** Embed only this expression in trusted script. Pass messages as data and re-redact on receipt. */
export function pageMessageRedactorSource(): string {
  return '(' + redactPageMessage.toString() + ')';
}
