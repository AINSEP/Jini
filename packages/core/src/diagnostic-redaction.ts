import { redactSecrets } from './redact.js';
import type { SecretRedactionPattern } from './redaction-patterns.js';
import { escapeRegExp } from './text/escape.js';

const diagnosticPatterns: readonly SecretRedactionPattern[] = [
  { name: 'path', regex: /(["'])(?:file:\/\/|[a-zA-Z]:[\\/]|\\\\|\/)[^\r\n]*?\1/g },
  // An unquoted absolute path can include spaces. Preserve the text preceding it and ignore a URL scheme delimiter.
  { name: 'path', regex: /(?<![\w+/-])(?:file:\/\/|[a-zA-Z]:[\\/]|\\\\|\/(?!\/)|(?<!:)\/\/)[^\r\n"'<>]*/g },
  { name: 'key', regex: /sk-[\w-]{6,}/g },
  { name: 'token', regex: /[A-Za-z0-9+/_-]{32,}={0,2}/g },
];

function environmentPatterns(value: string): SecretRedactionPattern[] {
  // Diagnostic messages may include serialized values. Apply the boundary rule to their original length.
  const spellings = new Set([value, JSON.stringify(value).slice(1, -1)]);
  return [...spellings].map(spelling => {
    const literal = escapeRegExp({ text: spelling });
    // Short values such as "1" are sensitive only at boundaries, so HTTP status codes stay readable.
    const source = value.length < 8 ? `(?<![A-Za-z0-9])${literal}(?![A-Za-z0-9])` : literal;
    return { name: 'env', regex: new RegExp(source, 'g') };
  });
}

/** Redact diagnostic text, then return its first line capped at 500 code units by default. */
export function redactDiagnosticDetail(
  { input }: { input: string },
  { environmentValues = [], exactSecrets = [], maxLength = 500 }: {
    environmentValues?: Iterable<string | undefined>;
    exactSecrets?: readonly string[];
    maxLength?: number;
  } = {},
): string {
  const values = [...new Set(environmentValues)].filter((value): value is string => Boolean(value));
  const extraPatterns = [...diagnosticPatterns, ...values.flatMap(environmentPatterns)];
  // Redact before truncating so a multiline value matches in full.
  const [firstLine = ''] = redactSecrets({ input }, { extraPatterns, exactSecrets }).split(/\r\n?|\n/, 1);
  return firstLine.slice(0, maxLength);
}
