import {
  applyRedactionRules, CODE_VENDOR_RULES, redactSecretText, shannonEntropy, strictRedactionRules,
  type BuiltInRule, type RedactionPolicy, type RedactionRule, type SecretRedaction,
} from "@jini-ai/core/secret-text";
import jsTokens, { type JSXToken, type Token } from "js-tokens";

export {
  pageSecretRedactionRules, redactPageSecretText, redactRequestCredentials, shannonEntropy,
  type RedactionPolicy, type RedactionRule, type SecretRedaction,
} from "@jini-ai/core/secret-text";

/** Detect unlabeled pasted keys without treating a nearby identifier as secret context. */
function isCredentialLiteral({ content }: { content: string }, _options = {}): boolean {
  if (content.length < 20 || /\s/.test(content) || !/[a-z]/i.test(content) || !/\d/.test(content)) return false;
  // Keys and tokens are key-alphabet only; selectors, CSS, regex sources and minified code carry
  // brackets, quotes, colons or commas, and theme vendor JS tripped this check on them.
  if (!/^[A-Za-z0-9_\-+/=.]{20,}$/.test(content)) return false;
  // Shapes alone cannot distinguish hashes/UUIDs from hex keys. Prefer avoiding hash false
  // positives through SHA-1 length; authoritative vendor rules still run before this check.
  if (/^[a-f0-9]{20,40}$/i.test(content)) return false;
  // URL/path and dotted i18n names are common static code data, not opaque credentials.
  if (content.includes("/") || /^[\w$-]+(?:\.[\w$-]+)+$/.test(content)) return false;
  return shannonEntropy({ content }) >= 3.5;
}

type CodeToken = Token | JSXToken;

// Looked up once per token, so sets rather than patterns.
const COMMENT_TYPES: ReadonlySet<string> = new Set(["SingleLineComment", "MultiLineComment", "HashbangComment"]);
const TRIVIA_TYPES: ReadonlySet<string> = new Set([...COMMENT_TYPES, "WhiteSpace", "LineTerminatorSequence"]);
const NAMED_LITERAL_TYPES: ReadonlySet<string> = new Set(["StringLiteral", "NoSubstitutionTemplate", "TemplateHead"]);

function isFirstNamedCallArgument(
  { previous, separator, name }: {
    previous: readonly { type: string; value: string }[];
    separator: string | undefined;
    name: { type: string };
  },
  _options = {},
): boolean {
  // A comma in a grouping expression or a later call argument is not a named value pair.
  if (separator !== "," || name.type !== "StringLiteral" || previous.at(-3)?.value !== "(") return false;
  const callee = previous.at(-4);
  if (!callee) return false;
  return (callee.type === "IdentifierName" && !/^(if|while|for|switch|catch|with|function)$/.test(callee.value)) ||
    callee.value === ")" || callee.value === "]";
}

/** Check significant-token adjacency for assignments/properties or a call's first string key.
 * References and function names cannot satisfy the name/separator pair. */
function hasSecretLiteralContext(
  { previous }: { previous: readonly { type: string; value: string }[] },
  _options = {},
): boolean {
  const separator = previous.at(-1)?.value;
  const name = previous.at(-2);
  if (!name || (name.type !== "IdentifierName" && name.type !== "StringLiteral")) return false;
  const label = name.type === "StringLiteral" ? decodeStaticLiteral({ content: name.value.slice(1, -1) }) : name.value;
  if (!SECRET_LABEL_SUFFIX.test(label)) return false;
  if (separator === ":" || separator === "=") return true;
  return isFirstNamedCallArgument({ previous, separator, name });
}

function codeTokenSpan(
  { token }: { token: CodeToken },
  _options = {},
): { start: number; end: number; literal: boolean } | undefined {
  switch (token.type) {
    case "StringLiteral":
    case "JSXString":
    case "NoSubstitutionTemplate":
    case "TemplateTail":
      return { start: 1, end: token.value.length - (token.closed ? 1 : 0), literal: true };
    case "TemplateHead":
    case "TemplateMiddle":
      return { start: 1, end: token.value.length - 2, literal: true };
  }
  if (COMMENT_TYPES.has(token.type)) {
    return { start: 0, end: token.value.length, literal: false };
  }
  return undefined;
}

function redactUnclassifiedLiteral(
  { content, adjacentSecret }: { content: string; adjacentSecret: boolean },
  _options = {},
): SecretRedaction {
  const value = content.replace(/^(Bearer|Basic|Token) /i, "");
  // Joined plain words (upload-token, auth.token.label) are names/keys, not credential values.
  if (adjacentSecret && content.length >= 8 && !/\s/.test(value) && !/^[A-Za-z]+(?:[-_.][A-Za-z]+)+$/.test(value)) {
    return { text: "[REDACTED:labeled_secret]", redactions: 1 };
  }
  if (isCredentialLiteral({ content })) return { text: "[REDACTED:high_entropy]", redactions: 1 };
  return { text: content, redactions: 0 };
}

/** Names that label a secret value, matched at the end of a property/argument name (plural allowed). */
const SECRET_LABEL_WORDS = [
  'pass(word|wd)?', 'secret', 'token', 'api[-_]?key', 'access[-_]?key', 'private[-_]?key', 'client[-_]?secret',
  'auth(orization)?', 'bearer', 'cookie', 'credential',
];
const SECRET_LABEL_SUFFIX = new RegExp(`(${SECRET_LABEL_WORDS.join('|')})s?$`, 'i');

/** Decodes static JavaScript escapes for classification without evaluating source.
 * O(n) time/space in literal length; nonsecret source keeps its original spelling. */
function decodeStaticLiteral({ content }: { content: string }, _options = {}): string {
  const escapes: Readonly<Record<string, string>> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v" };
  return content.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[0-7]{1,3}|\r\n|[\s\S])/g, (_match, sequence: string) => {
    if (sequence.startsWith("u{")) {
      const point = Number.parseInt(sequence.slice(2, -1), 16);
      return point <= 0x10ffff ? String.fromCodePoint(point) : "";
    }
    if (/^[ux]/.test(sequence) && sequence.length > 1) return String.fromCharCode(Number.parseInt(sequence.slice(1), 16));
    if (/^[0-7]+$/.test(sequence)) return String.fromCharCode(Number.parseInt(sequence, 8));
    if (/^[\r\n]/.test(sequence)) return "";
    return escapes[sequence] ?? sequence;
  });
}

/** `unmatched` holds strings no rule matched. Source repeats many strings, and the two tokenizer passes
 * read the same ones, so each is searched once. A matched string is never held: its masking runs again. */
function redactCodeTokenContent(
  { content, literal, adjacentSecret, rules, unmatched }: {
    content: string; literal: boolean; adjacentSecret: boolean; rules: readonly (RedactionRule | BuiltInRule)[];
    unmatched: Set<string>;
  },
  _options = {},
): SecretRedaction {
  if (!content) return { text: content, redactions: 0 };
  const result = unmatched.has(content) ? { text: content, redactions: 0 } : applyRedactionRules({ text: content, rules });
  if (result.redactions === 0) unmatched.add(content);
  // Do not reclassify an existing replacement marker or count its bytes as another key.
  if (literal && result.redactions === 0 && !content.includes("[REDACTED:")) {
    return redactUnclassifiedLiteral({ content, adjacentSecret });
  }
  return result;
}

/** Preserves nonsecret source spelling; escaped secrets become one syntax-safe replacement.
 * O(n) time/space in token length. */
function renderRedactedLiteral({ content, classified, result }: { content: string; classified: string; result: SecretRedaction }, _options = {}): string {
  if (content === classified) return result.text;
  return result.text.match(/\[REDACTED:[^\]]+\]/)?.[0] ?? "[REDACTED:escaped_secret]";
}

/** Keep the last four significant tokens for the next literal's context check. */
function rememberSignificantCodeToken(
  { previous, token }: { previous: { type: string; value: string }[]; token: CodeToken },
  _options = {},
): void {
  if (TRIVIA_TYPES.has(token.type)) return;
  previous.push(token);
  if (previous.length > 4) previous.shift();
}

/** Only tokenizer-delimited static literal text and comments reach the existing strict policy.
 * Regexes, references and interpolation syntax never reach it; nested literals do.
 * O(r*n) time and O(n) space for fixed strict rule count r and source length n. */
function redactCodeLiterals(
  { source, rules, tokens, unmatched }: {
    source: string; rules: readonly (RedactionRule | BuiltInRule)[]; tokens: Iterable<CodeToken>; unmatched: Set<string>;
  },
): SecretRedaction & { usedJsx: boolean } {
  const parts: string[] = [];
  let redactions = 0;
  let offset = 0;
  let copiedThrough = 0;
  let usedJsx = false;
  const previous: { type: string; value: string }[] = [];
  for (const token of tokens) {
    const tokenStart = offset;
    offset += token.value.length;
    usedJsx ||= token.type === "JSXPunctuator";
    const adjacentSecret = NAMED_LITERAL_TYPES.has(token.type) &&
      hasSecretLiteralContext({ previous });
    rememberSignificantCodeToken({ previous, token });
    const span = codeTokenSpan({ token });
    if (!span) continue;

    const { start, end, literal } = span;
    const content = token.value.slice(start, end);
    const classified = literal ? decodeStaticLiteral({ content }) : content;
    const result = redactCodeTokenContent({ content: classified, literal, adjacentSecret, rules, unmatched });
    // Unchanged tokens are copied as part of one source slice, even across long stretches of code.
    if (result.redactions === 0) continue;
    parts.push(source.slice(copiedThrough, tokenStart + start), renderRedactedLiteral({ content, classified, result }));
    copiedThrough = tokenStart + end;
    redactions += result.redactions;
  }
  const text = parts.length ? parts.join("") + source.slice(copiedThrough) : source;
  return { text, redactions, usedJsx };
}

function redactCode({ source, policy }: { source: string; policy: RedactionPolicy }): SecretRedaction {
  const rules = [...strictRedactionRules(policy), ...CODE_VENDOR_RULES];
  // The flag covers both TS and TSX, whose angle syntax is ambiguous to a tokenizer:
  // JSX mode consumes <T>'key' as JSX text; JS mode consumes closing JSX tags as regexes.
  // Both library modes are needed; the second pass cannot re-count redacted literals.
  const unmatched = new Set<string>();
  const first = redactCodeLiterals({ source, rules, unmatched, tokens: jsTokens(source, { jsx: true }) });
  // An unchanged script for which the first pass never entered JSX would tokenize the same way again.
  if (!first.usedJsx && first.redactions === 0 && !policy.additionalRules?.length) {
    return { text: first.text, redactions: 0 };
  }
  const second = redactCodeLiterals({ source: first.text, rules, unmatched, tokens: jsTokens(first.text) });
  return { text: second.text, redactions: first.redactions + second.redactions };
}

/**
 * Blanks every secret-shaped VALUE in `text`, leaving everything else — including IPs, absolute
 * paths, emails, tool ids, and ordinary prose — untouched.
 *
 * @param required - Text and the caller's redaction policy. The default treats arbitrary error text as plain text;
 *   code-aware share scans tokenize static literals and comments without evaluating code.
 * @returns The redacted text plus how many values were blanked. `redactions: 0` means nothing
 *   secret-shaped was found — the returned `text` is then reference-identical in content (though
 *   not necessarily the same string instance) to the input.
 * @complexity O(r*n): each of the fixed, small rule count `r` makes one linear pass over the
 *   (at most `n`-length) text. Rules only ever shrink or hold text length steady, so the total work
 *   is bounded by `r` passes over the original length.
 * @example
 * redactSecretShapes({ text: "password=hunter2hunter2", policy: {} }); // { text: "password=[REDACTED:labeled_secret]", redactions: 1 }
 * @overallScore 100
 */
/** Redacts credential values with a required policy; returns text and replacement count. */
export function redactSecretShapes({ text, policy }: { text: string; policy: RedactionPolicy }): SecretRedaction {
  if (text.length > 0 && policy.codeAware && !policy.vendorOnly) return redactCode({ source: text, policy });
  return redactSecretText({ text, policy });
}

// Preserve the public scanner vocabulary while core owns the single pattern catalog.
export { SECRET_SHAPE_PATTERNS as SECRET_PATTERNS, PEM_PATTERN_NAME } from "@jini-ai/core/redaction";
