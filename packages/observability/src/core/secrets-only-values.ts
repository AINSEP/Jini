import { LABELED_SECRET_LABELS } from "./secrets-only-names.js";

// Deep serialized values have an owner before the bare auth and assignment rules run.
export const NOT_DEEP_QUOTED = String.raw`(?!\\{2,}["'])`;
// An unquoted run that ends at a quote which opens a string (`String("x")`, `value:"x"`, `b"x"`) takes
// that string too, to its closing quote or the end of the line. A quote after anything else closes one.
const OPENS_STRING = String.raw`(?:[\[({<:]|=\s{0,8}[bBfFrRuU@$]{1,2})`;
// String bodies here consume runs of ordinary characters: an alternation taken once per character
// keeps backtracking state for each one and overflows on a value of a few megabytes.
export const OPENED_STRING = String.raw`(?:(?<=${OPENS_STRING})(?:"[^"\\\r\n]*(?:\\[^\r\n][^"\\\r\n]*)*"?` +
  String.raw`|'[^'\\\r\n]*(?:\\[^\r\n][^'\\\r\n]*)*'?)` +
  String.raw`|(?<=${OPENS_STRING}\\)["'][^\\\r\n]*(?:\\(?!["'])[^\\\r\n]*)*(?:\\["'])?)?`;

// `Email for your password: ada@example.com` is a form answer, not a credential. The whole value
// must be the address, so `password: p@ss.word!23` is still masked.
const NOT_A_MAIL_ADDRESS = String.raw`(?![\w.+-]{1,64}@(?:[\w-]{1,63}\.){1,8}[a-z]{2,24}(?![^\s"',;}]))`;

export const COLON_ASSIGNMENT_RULE = {
  kind: "labeled_secret",
  // Colon form: `api_key: <value>`, `{ api_key: 'value' }`, `\"api_key\":\"value\"` (2026-09-16
  // security review). The `=` and double-quoted-JSON rules above miss every one of these, and they
  // are the shapes a real failure arrives in most often — `util.inspect` of a request config, a
  // YAML/pretty-printed body, or a JSON error body embedded inside ANOTHER JSON string, where the
  // escaped `\"` defeats the plain JSON rule.
  //
  // Prose is kept out by the VALUE's own shape rather than by banning the colon: a quoted value is
  // always taken, an unquoted one only when it is a single ≥12-character token. That is what keeps
  // this file's Must NOT change list intact — `password: must be at least 8 characters` stops at
  // the 4-character `must`, and `token expired at ...` has no colon at all.
  // Match the whole key; multi-word labels above additionally require an opaque value.
  pattern: new RegExp(
    `(?<![A-Za-z0-9])((?:\\\\?["'])?)((?:[A-Za-z0-9]{1,32}[_-]){0,6}(?:${LABELED_SECRET_LABELS}))\\1(\\s*:\\s*)(?:(\\\\?["'])(?!\\[REDACTED)[^"'\\\\\\r\\n]+\\4|${NOT_DEEP_QUOTED}(?!\\[REDACTED)${NOT_A_MAIL_ADDRESS}[^\\s"',;}]{12,}${OPENED_STRING})`,
    "gi",
  ),
  replacement: `$1$2$1$3$4[REDACTED:labeled_secret]$4`,
};

// A standalone label in a sentence is ambiguous. Quoted keys, qualified names and assignments
// supply credential context of their own and use the existing rules.
const PROSE_LABEL = String.raw`(?<![\w.'"\\-])(?:session|token|key|secret|password)`;
const PROSE_SEPARATOR = String.raw`[ \t]*:[ \t]+`;
// The ordinary-word exception. A password label is left out: passwords are often one plain word.
const KEEP_LABEL = String.raw`(?<![\w.'"\\-])(?:session|token|key|secret)`;
// A short word or count stays. A longer value can be a key or passphrase, so it stays only as one
// plain word that a sentence carries on from (`acknowledgement of receipt`), never on its own.
const SHORT_VALUE = String.raw`(?=[a-z\d-]{1,11}[.!?,;]?(?=\s|$))(?:[a-z]{1,11}(?:-[a-z]{1,11}){0,3}|\d{1,3})[.!?,;]?(?=\s|$)`;
const SENTENCE_WORD = String.raw`[a-z]{12,24}(?=[ \t]+[a-z]{1,24}[.!?,;]?(?=\s|$))`;
export const KEEP_PROSE = String.raw`(?!${KEEP_LABEL}${PROSE_SEPARATOR}(?:${SHORT_VALUE}|${SENTENCE_WORD}))`;

// Covers an opaque value under a generic label or a short mixed value under a password label.
// Leave address-shaped contact details to the same exception as the other colon rules.
const COLON_VALUE_CHARACTER = String.raw`[^\s"',;}\])]`;
export const PROSE_CREDENTIAL_RULE = {
  kind: "labeled_secret",
  pattern: new RegExp(String.raw`(${PROSE_LABEL})(${PROSE_SEPARATOR})(?!\[REDACTED)${NOT_A_MAIL_ADDRESS}` +
    String.raw`(?=${COLON_VALUE_CHARACTER}*[a-z])(?=${COLON_VALUE_CHARACTER}*\d)${COLON_VALUE_CHARACTER}{8,}${OPENED_STRING}`, "gi"),
  replacement: "$1$2[REDACTED:labeled_secret]",
};
