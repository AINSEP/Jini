// The label and header names of the secret-only policy, and where their quoted values start.
import { VALUE_OPENERS } from "@jini-ai/core/redaction";

/** Labels a bare `label=value`, `"label":"value"`, or `?label=value` assignment may carry — see
 *  this file's header's Must NOT change list for why a bare prose colon (`password: must be...`)
 *  is deliberately excluded from all three shapes below. */
export const LABELED_SECRET_LABELS =
  "password|passwd|pwd|passphrase|passcode|secret|client_secret|client[-_]?key|secret[-_]?key|access[-_]?key|api_key|apikey|access_token|refresh_token|id_token|auth_token|token|private_key|secret_access_key|signing_secret|webhook_secret";

// The segment counts are bounded: some rules may start at any `x-` inside a long dashed run, and an
// unbounded repeat would rescan the rest of the run from each one.
export const AUTH_HEADER_NAMES = "(?:proxy-)?authorization|api-key|x-(?:[a-z0-9]{1,64}-){0,16}(?:auth(?:orization)?|key|token|secret|credential)";
export const AUTH_SCHEMES = "Bearer|Basic|Token|Digest|ApiKey";

/** Where a label starts and its separator ends: groups 1 and 2 of every assignment rule. A `wrapped`
 * separator may take brackets, where a quoted string before `:` is an object's key. */
export interface NamedStart {
  readonly start: string;
  readonly flags: string;
  readonly wrapped?: boolean;
  /** The list this start is looked for in. The closing quote is then consumed, so that each match is
   * one whole string and never begins at the quote that closes one. */
  readonly within?: RegExp;
  readonly needs?: RegExp | undefined;
}

export const WHOLE_NAME: NamedStart = { start: String.raw`(?<![A-Za-z0-9])(${LABELED_SECRET_LABELS})(\s*=\s*)`, flags: "gi" };

// An explicit session label takes the same value forms as an ordinary assignment.
// Explicit here means a session ID or a quoted session key; these still accept short credentials.
export const SESSION_START: NamedStart = {
  start: String.raw`(?<![\w.-])(session(?:_?id(?:\\?["'])?|\\?["']))(\s*[:=]\s*)`, flags: "gi",
};
export const BARE_SESSION_START: NamedStart = {
  start: String.raw`(?<![\w.-])(session)(\s*[:=]\s*)`, flags: "gi",
};

// `dbPassword`, `clientSecret`, `DBPassword`: a label that is the last step of a camel-case name. The case is the
// boundary, so these rules run without `i`. Paging and tokenizer names (`nextPageToken`) are not credentials.
export const CAMEL_NAME = String.raw`(?:(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z]))` +
  String.raw`(?!(?<=[Nn]ext|[Pp]rev|[Pp]revious|[Pp]age|[Cc]ontinuation|[Ss]ync|[Rr]esume|[Ss]top|[Pp]ad|[Ee]os|[Bb]os|[Uu]nk|[Ss]ep|[Cc]ls|[Mm]ax|[Mm]in)Token)` +
  "(?:Password|Passwd|Pwd|Passphrase|Passcode|Secret|SecretKey|ClientKey|Token|ApiKey|APIKey|AccessKey|PrivateKey)";
export const CAMEL_CLOSED = String.raw`(${CAMEL_NAME}(?:\\?["'])?)(\s*[:=]\s*)`;
// Quoted values inside brackets (`={"x"}`, `: ["a", "b"]`), after any label or header name. The name may
// be a quoted key. A cookie under a key is taken from a bare quoted string too: its own rule stops there.
const WRAPPED_NAMES = [
  { before: "(?<![A-Za-z0-9])", name: `(?:${LABELED_SECRET_LABELS}|${AUTH_HEADER_NAMES}|(?:set-)?cookie)`, flags: "gi" },
  { before: "", name: CAMEL_NAME, flags: "g" },
];
// A quoted name may sit in brackets before its separator (`headers["cookie"] =`).
const KEY_END = String.raw`(?:\\?["'](?:\](?=\s{0,64}[:=]))?)?`;
export const COOKIE_KEY_START: NamedStart = {
  start: String.raw`(?<![a-z0-9-])((?:set-)?cookie${KEY_END})(\s*:\s*)`, flags: "gi", wrapped: true,
};
// Any closed quoted string, plain or escaped.
export const LISTED_STRING = String.raw`(?:"[^"\\\r\n]*(?:\\[^\r\n][^"\\\r\n]*)*"|'[^'\\\r\n]*(?:\\[^\r\n][^'\\\r\n]*)*'` +
  String.raw`|\\"[^\\\r\n]*(?:\\\\(?:\\["'])?[^\\\r\n]*)*\\"|\\'[^\\\r\n]*(?:\\\\(?:\\["'])?[^\\\r\n]*)*\\')`;
// What every wrapped and listed rule for a name starts with, up to the first quote.
const WRAPPED_NEEDS = WRAPPED_NAMES.map(({ before, name, flags }) => (
  new RegExp(String.raw`${before}(?:${name})${KEY_END}\s*[:=]\s*${VALUE_OPENERS}\\?["']`, flags.replace("g", ""))
));
export const WRAPPED_STARTS: readonly NamedStart[] = WRAPPED_NAMES.map(({ before, name, flags }, at) => (
  { start: String.raw`${before}(${name}${KEY_END})(\s*[:=]\s*${VALUE_OPENERS})`, flags, wrapped: true, needs: WRAPPED_NEEDS[at] }
));
// The second and later strings of a list. A whole labelled list is found first, from its label forward,
// so text with no such list costs nothing more. A last string with no closing quote runs to the line end.
// One match holds a bounded number of strings, far beyond a real list, so a huge one cannot overflow.
// An item is a string or a word such as `null` or `1`; a string before `:` is a key and ends the list. Brackets may open or close around a comma, at any
// nesting; depth is not counted, because a pattern that nests could overflow on a huge list.
// That was the flat scan. A bounded nested item now owns its own closing bracket so a top-level
// comma after the labelled value cannot pull in neighbouring values.
const LIST_WORD = String.raw`${LISTED_STRING}|[\w.+-]{1,64}`;
const NOT_A_KEY = String.raw`(?!${LISTED_STRING}\s{0,8}:)`;
const SCALAR_ITEM = String.raw`${NOT_A_KEY}(?:${LIST_WORD})`;
const LIST_START = String.raw`[\[({]\s{0,64}`;
const LIST_COMMA = String.raw`\s{0,64},\s{0,64}`;

function listItemWithChild(item: string): string {
  const child = String.raw`${LIST_START}(?:${item}(?:${LIST_COMMA}${item}){0,2048})?\s{0,64}[\])}]`;
  return String.raw`(?:${SCALAR_ITEM}|${child})`;
}

const FIRST_ITEM = Array.from({ length: 4 }).reduce<string>(item => listItemWithChild(item), SCALAR_ITEM);
// Only an item after a comma may be unclosed: before the first comma it would be tried against every
// later one, which costs the square of the line.
const LIST_ITEM = String.raw`(?:${FIRST_ITEM}|${NOT_A_KEY}\\?["'][^\r\n]*)?`;
// The opener chain also finds values in a cut nested list without consuming any unmatched closer.
const LIST = String.raw`(?:${LIST_START}|${VALUE_OPENERS})(?:${FIRST_ITEM})?(?:${LIST_COMMA}${LIST_ITEM}){1,100000}`;
export const LISTED_STARTS: readonly NamedStart[] = WRAPPED_NAMES.map(({ before, name, flags }) => ({
  start: String.raw`()([\[(,]\s{0,64})`,
  flags: "g",
  wrapped: true,
  within: new RegExp(String.raw`${before}(?:${name})${KEY_END}\s{0,64}[:=]\s{0,64}${LIST}`, flags),
  needs: new RegExp(String.raw`${before}(?:${name})${KEY_END}\s*[:=]\s*[\[({]`, flags.replace("g", "")),
}));

// Strings held in an object under a label that names a secret, one object inside it included. A schema
// describes the secret and holds none.
const SCHEMA = String.raw`[^{}]{0,256}?(?<![\w$])type\\?["']?\s{0,8}:\s{0,8}\\?["'](?:string|number|integer|boolean|object|array|null)\\?["']`;
// Treat braces in quoted values as text, and consume each plain run in one piece.
const OBJECT_TEXT = String.raw`${LISTED_STRING}|[^{}"'\\]+(?=[{}"'\\]|$)|\\(?!["'])`;
const INNER_OBJECT = String.raw`\{(?:${OBJECT_TEXT}|\{(?:${OBJECT_TEXT}){0,2048}\}){0,2048}\}`;
const OBJECT_PART = String.raw`${OBJECT_TEXT}|${INNER_OBJECT}`;
const OBJECT_NAME = String.raw`(?<![A-Za-z0-9])(?:${LABELED_SECRET_LABELS})${KEY_END}\s{0,64}[:=]\s{0,64}\{`;
export const OBJECT_START: NamedStart = {
  start: String.raw`()([:\[(,]\s{0,64})`,
  flags: "g",
  wrapped: true,
  within: new RegExp(String.raw`${OBJECT_NAME}(?!${SCHEMA})(?:${OBJECT_PART}){0,100000}`, "gi"),
  needs: new RegExp(OBJECT_NAME, "i"),
};

// A name quoted inside brackets, before a plain quoted value (`headers["authorization"] = "x"`).
export const BRACKET_STARTS: readonly NamedStart[] = [
  { start: String.raw`(?<![A-Za-z0-9])((?:${LABELED_SECRET_LABELS}|${AUTH_HEADER_NAMES}|(?:set-)?cookie)\\?["']\])(\s*=\s*)`, flags: "gi" },
  { start: String.raw`((?:${CAMEL_NAME})\\?["']\])(\s*=\s*)`, flags: "g" },
];

// The rest of an authorization value that the header rules cannot take: a quoted value after its
// scheme (`Bearer "x"`), and a quoted `token="x"` parameter, whose name an earlier rule has masked.
// The value must follow its quote at once, so that a quote which closes a string is not read as one
// that opens a value.
const AUTH_SEPARATOR = String.raw`(?<![a-z0-9-])((?:${AUTH_HEADER_NAMES})\s*(?:["']\]?\s*)?[:=]\s*`;
const AUTH_VALUE_AHEAD = String.raw`(?=\\?["'][^\s+,;:.)\]}"'\\])`;
export const AUTH_QUOTED_STARTS: readonly NamedStart[] = [
  { start: String.raw`${AUTH_SEPARATOR}["']?)((?:${AUTH_SCHEMES})[ \t]+)${AUTH_VALUE_AHEAD}`, flags: "gi" },
  { start: String.raw`${AUTH_SEPARATOR}(?:${AUTH_SCHEMES})[ \t]+)(\[REDACTED:auth_header\])${AUTH_VALUE_AHEAD}`, flags: "gi" },
];
