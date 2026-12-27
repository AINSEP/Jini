import { PRIVATE_KEY_RULE, VENDOR_KEY_RULES, DOTTED_VENDOR_KEY_RULES, SIGNED_QUERY_RE, VALUE_OPENERS } from "@jini-ai/core/redaction";
import jsTokens, { type JSXToken, type Token } from "js-tokens";
import {
  AUTH_HEADER_NAMES, AUTH_QUOTED_STARTS, AUTH_SCHEMES, BRACKET_STARTS, CAMEL_CLOSED, CAMEL_NAME, COOKIE_KEY_START,
  LABELED_SECRET_LABELS, LISTED_STARTS, LISTED_STRING, OBJECT_START, SESSION_START, WHOLE_NAME, WRAPPED_STARTS, type NamedStart,
} from "./secrets-only-names.js";

// Paths and network addresses are useful failure diagnostics and are not credential values.
// Share the vendor credential catalog so adding a vendor cannot leave a second redaction list stale.
/** Secret-only error-display policy. Preserves paths, network addresses, emails, timestamps,
 * tool IDs and ordinary prose. Ordered rules are idempotent; product formats come from policy. */

/** One (text in, text + count out) redaction pass. `redactions` is the number of values blanked —
 *  zero for text with nothing secret-shaped in it. */
export interface SecretRedaction {
  readonly text: string;
  readonly redactions: number;
}

/** One ordered rule: a global pattern and how to rebuild its replacement from the match's capture
 *  groups. Private — callers only ever see {@link redactSecretShapes}'s aggregate result. */
export interface RedactionRule {
  readonly kind: string;
  readonly pattern: RegExp;
  readonly replacement: (required: { match: readonly (string | undefined)[] }) => string;
}

/** Built-in rules use capture templates so the strict policy can cross a page boundary as data.
 * A rule with `within` runs only inside that pattern's matches. A rule with `needs` can only match text
 * that pattern matches, so rules sharing one are skipped after a single failed search. */
type BuiltInRule = Omit<RedactionRule, "replacement"> & {
  readonly replacement: string; readonly within?: RegExp; readonly needs?: RegExp;
};
type PagePattern = { readonly source: string; readonly flags: string };
type PageRule = PagePattern & { readonly replacement: string; readonly within?: PagePattern };

/** Adds the `g` flag when a source pattern (e.g. a caller's rule, authored for a
 *  single `RegExp.exec` caller) does not already carry it — `String.replace` only replaces every
 *  match when the pattern is global. Mirrors `secret-scan-guard.ts`'s own `scanTextForSecrets`. */
function withGlobalFlag(flags: string): string {
  return flags.includes("g") ? flags : `${flags}g`;
}

// Parts of the auth-header rule below. The separator's optional quote now carries its own trailing
// space run (`\s*(?:["']\s*)?` matches exactly what `\s*["']?\s*` did) so two adjacent `\s*` runs no
// longer backtrack against each other across long whitespace.
// A quoted value inside brackets (`={"x"}`, `: ["x"]`) belongs to the wrapped rules, so every rule that
// would stop at its quote skips it.
const NOT_WRAPPED = String.raw`(?!(?<=[:=]\s{0,64})${VALUE_OPENERS}\\*["'])`;
// Deep serialized values have an owner before the bare auth and assignment rules run.
const NOT_DEEP_QUOTED = String.raw`(?!\\{2,}["'])`;
// An unquoted run that ends at a quote which opens a string (`String("x")`, `value:"x"`, `b"x"`) takes
// that string too, to its closing quote or the end of the line. A quote after anything else closes one.
const OPENS_STRING = String.raw`(?:[\[({<:]|=\s{0,8}[bBfFrRuU@$]{1,2})`;
// String bodies here consume runs of ordinary characters: an alternation taken once per character
// keeps backtracking state for each one and overflows on a value of a few megabytes.
const OPENED_STRING = String.raw`(?:(?<=${OPENS_STRING})(?:"[^"\\\r\n]*(?:\\[^\r\n][^"\\\r\n]*)*"?` +
  String.raw`|'[^'\\\r\n]*(?:\\[^\r\n][^'\\\r\n]*)*'?)` +
  String.raw`|(?<=${OPENS_STRING}\\)["'][^\\\r\n]*(?:\\(?!["'])[^\\\r\n]*)*(?:\\["'])?)?`;
const AUTH_VALUE = String.raw`${NOT_WRAPPED}${NOT_DEEP_QUOTED}(?!\[REDACTED)(?:(?!\x60(?=[\s"'.,);]|$))(?!\\["'])[^\s"'),;])+${OPENED_STRING}`;
// A custom header carrying an explicit HTTP auth scheme supplies credential context even when
// its name is otherwise opaque. Generic headers with bare values still use the name allowlist.
const SCHEME_HEADER_NAMES = String.raw`(?:proxy-)?authorization|api-key|x-[a-z0-9]+(?:-[a-z0-9]+)*`;
const SCHEME_HEADER = String.raw`(?<![a-z0-9-])(${SCHEME_HEADER_NAMES})(\s*(?:\\?["']\s*)?[:=]\s*(?:\\?["'])?)`;
const DIGEST_PARAMETER = String.raw`[\w-]+[ \t]*=[ \t]*(?:${LISTED_STRING}|[^\s"'\\,;}]+)`;
const DIGEST_AUTH_HEADER_RE = new RegExp(
  String.raw`${SCHEME_HEADER}(Digest[ \t]+)${DIGEST_PARAMETER}(?:[ \t]*,[ \t]*${DIGEST_PARAMETER})*`, 'gi',
);
const CUSTOM_SCHEME_VALUE_RE = new RegExp(
  String.raw`${SCHEME_HEADER}((?:Basic|Bearer|Token|ApiKey)[ \t]+)${AUTH_VALUE}`, 'gi',
);
const AUTH_HEADER_VALUE_RE = new RegExp(
  String.raw`(?<![a-z0-9-])(${AUTH_HEADER_NAMES})(\s*(?:\\?["']\s*)?[:=]\s*(?:\\?["'])?)` +
    String.raw`(?:((?:${AUTH_SCHEMES})\s+)${AUTH_VALUE}|(?!(?:${AUTH_SCHEMES})(?:\s|\\?["']|[\x60),;]|$))${AUTH_VALUE})`,
  "gi",
);

// `Email for your password: ada@example.com` is a form answer, not a credential. The whole value
// must be the address, so `password: p@ss.word!23` is still masked.
const NOT_A_MAIL_ADDRESS = String.raw`(?![\w.+-]{1,64}@(?:[\w-]{1,63}\.){1,8}[a-z]{2,24}(?![^\s"',;}]))`;

// `currentPwd: /srv/app` is a working directory.
const NOT_A_DIRECTORY = String.raw`(?!(?<=Pwd\\?["']?\s{0,4}[:=]\s{0,4})~?/)`;

/** Assignment form only — never a bare prose colon (`password: must be...` is untouched). `keep`
 *  adds a lookahead for values to leave alone. A value behind `\"` belongs to the quoted rules.
 *  A session label may also use a colon. */
function assignmentRule(keep: string, { start, flags }: NamedStart): BuiltInRule {
  return {
    kind: "labeled_secret",
    pattern: new RegExp(String.raw`${start}${NOT_WRAPPED}(?!\[REDACTED)(?!\\+["'])${keep}([^\s"'&,;})]+)${OPENED_STRING}`, flags),
    replacement: `$1$2[REDACTED:labeled_secret]`,
  };
}

/** `label="value"`: the quotes stay and only the value is masked. The closing quote is never
 *  consumed, so a value cut off before it is masked to the end of its line and no further. */
function quotedAssignmentRules(keep: string, { start, flags, wrapped, within, needs }: NamedStart): readonly BuiltInRule[] {
  // `keyBody` reads each character one way only, so a string that is no key costs one pass to reject.
  const rule = (opening: string, character: string, keyBody: string, closing: number): BuiltInRule => ({
    kind: "labeled_secret",
    // A value that is one whole marker was already masked. A marker with more text beside it is
    // masked again: `"sk-…;hunter2"` would otherwise keep `hunter2`.
    pattern: new RegExp(
      String.raw`${start}${opening}(?!\[REDACTED:[\w:-]+\](?:\3|[\r\n]|$))` +
        (wrapped ? String.raw`(?!${keyBody}\3\s{0,8}:)` : "") + `${keep}(?:${character})+` +
        (within ? String.raw`(\3)?` : ""), flags,
    ),
    replacement: `$1$2$3[REDACTED:labeled_secret]${within ? `$${closing}` : ""}`,
    ...(within && { within }),
    ...(needs && { needs }),
  });
  return [
    rule(String.raw`(["'])`, String.raw`[^\\"'\r\n]+|\\[^\r\n]?|(?!\3)["']`,
      String.raw`[^\\"'\r\n]*(?:(?:\\[^\r\n]|(?!\3)["'])[^\\"'\r\n]*)*`, 4),
    // The same inside a JSON string, where each quote arrives as `\"`.
    rule(String.raw`(\\(["']))`, String.raw`[^\\\r\n]+|\\\\(?:\\["'])?|\\(?!\4)[^\\\r\n]?`,
      String.raw`[^\\\r\n]*(?:\\(?!\4)[^\r\n][^\\\r\n]*)*`, 5),
    // A repeatedly serialized value closes only at a quote with the same backslash run.
    // Consume each other run whole so its suffix cannot look like the delimiter.
    rule(String.raw`(\\{2,}["'])`, String.raw`[^\\\r\n]+|(?!\3)\\+(?!\\)`,
      String.raw`[^\\\r\n]*(?:(?!\3)\\+(?!\\)[^\\\r\n]*)*`, 4),
  ];
}

// Run before any rule that could consume the backslashes as an unquoted value. The label may
// itself be escaped, or the value may follow brackets. Leave an object's opening key readable.
const DEEP_ASSIGNMENT_RULES = quotedAssignmentRules("", {
  start: String.raw`(?<![a-z0-9])((?:${LABELED_SECRET_LABELS}|${AUTH_HEADER_NAMES}|(?:set-)?cookie)(?:\\*["'])?)(\s*[:=]\s*(?:${VALUE_OPENERS})?)(?=\\{2,}["'])`,
  flags: "gi",
  wrapped: true,
  needs: /(?<!\\)\\{2,}["']/,
});

/** Unquoted values under a camel-case name. Glued to `=`, any value but a switch or small count is taken.
 * Spaced or after `:` it must be one long word that does not read as a call or member reference. */
function camelBareRules(keep: string): readonly BuiltInRule[] {
  const rule = (start: string, value: string): BuiltInRule => ({
    kind: "labeled_secret",
    pattern: new RegExp(String.raw`${start}${NOT_WRAPPED}(?!\[REDACTED)${NOT_A_DIRECTORY}${value}${OPENED_STRING}`, "g"),
    replacement: `$1$2[REDACTED:labeled_secret]`,
  });
  const word = String.raw`[^\s"'\\&,;})]`;
  const ordinary = String.raw`(?!(?:true|false|null|undefined|none|yes|no|on|off|\d{1,3})(?![^\s"'\\&,;)\]}.]))`;
  return [
    rule(`(${CAMEL_NAME})(=)`, String.raw`${ordinary}${keep}(${word}+)`),
    rule(CAMEL_CLOSED, String.raw`(?![A-Za-z_$][\w$]{0,63}[.(\[<])${keep}(${word}{12,})`),
  ];
}

// `password={pwd}` is a template naming its variable: a bare name in braces, with no digits and
// nothing but punctuation after it (or nothing but the braces inside quotes), stays. `{hunter2}` is masked.
const assignmentRules = (keep: { readonly bare: string; readonly quoted: string }): readonly BuiltInRule[] =>
  [
    // Lists first: an unquoted first item (`[1, "x"]`) is masked with its bracket by the next rules.
    ...LISTED_STARTS.flatMap(start => quotedAssignmentRules(keep.quoted, start)),
    assignmentRule(keep.bare, WHOLE_NAME), ...quotedAssignmentRules(keep.quoted, WHOLE_NAME),
    ...camelBareRules(keep.bare), ...quotedAssignmentRules(keep.quoted, { start: CAMEL_CLOSED, flags: "g" }),
    ...[...WRAPPED_STARTS, COOKIE_KEY_START, OBJECT_START, ...BRACKET_STARTS, ...AUTH_QUOTED_STARTS]
      .flatMap(start => quotedAssignmentRules(keep.quoted, start)),
  ];
// An unquoted `true`, `false`, `null` or `undefined` is no credential, and neither is the call that
// a declared variable is set from (`const token = getToken(x)`).
const PLAIN_CODE = String.raw`(?!(?:true|false|null|undefined)[)\].,;}]*(?![^\s"'&])|={1,2}\s)` +
  String.raw`(?!(?<=\b(?:const|let|var)\s{1,4}[\w$]{0,64}\s{0,4}=\s{0,4})(?:await\s{1,4})?[A-Za-z_$]{1,64}(?:\.[A-Za-z_$]{1,64}){0,8}\([\w$ .,]{0,64}\)(?![^\s;,)\]}]))`;
const STRICT_KEEP = { bare: PLAIN_CODE, quoted: "" };
const PLACEHOLDER_KEEP = {
  bare: PLAIN_CODE + String.raw`(?!\{[A-Za-z_]+\}[.,;!)\]}"']*(?:[\s&]|$))`,
  quoted: String.raw`(?!\{[A-Za-z_]+\}\3)`,
};
const ASSIGNMENT_RULES = assignmentRules(STRICT_KEEP);
const PLACEHOLDER_KEEPING_RULES = assignmentRules(PLACEHOLDER_KEEP);

// A session name takes any value, so it runs after every other assignment rule: taking a following
// label (`session: api_key: x`) first would leave that label's value in view. For the same reason
// a value that is only the next session label is left for that label's own match.
function sessionRules(keep: typeof STRICT_KEEP): readonly BuiltInRule[] {
  const notNextLabel = String.raw`(?![\w.-]{0,64}session\s{0,8}[:=](?=[\s"']))`;
  return [assignmentRule(keep.bare + notNextLabel, SESSION_START), ...quotedAssignmentRules(keep.quoted, SESSION_START)];
}
const SESSION_RULES = sessionRules(STRICT_KEEP);
const PLACEHOLDER_KEEPING_SESSION_RULES = sessionRules(PLACEHOLDER_KEEP);

const COLON_ASSIGNMENT_RULE: BuiltInRule = {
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
const PROSE_VALUE = String.raw`(?:[a-z]{1,24}(?:-[a-z]{1,24}){0,3}|\d{1,3})[.!?,;]?(?=\s|$)`;
const KEEP_PROSE = String.raw`(?!${PROSE_LABEL}${PROSE_SEPARATOR}${PROSE_VALUE})`;
const PROSE_FALLBACKS: ReadonlyMap<BuiltInRule, BuiltInRule> = new Map(
  [COLON_ASSIGNMENT_RULE, SESSION_RULES[0]!, PLACEHOLDER_KEEPING_SESSION_RULES[0]!].map(rule => [rule, {
    ...rule, pattern: new RegExp(KEEP_PROSE + rule.pattern.source, rule.pattern.flags),
  }]),
);

// Covers an opaque value under a generic label or a short mixed value under a password label.
// Leave address-shaped contact details to the same exception as the other colon rules.
const COLON_VALUE_CHARACTER = String.raw`[^\s"',;}\])]`;
const PROSE_CREDENTIAL_RULE: BuiltInRule = {
  kind: "labeled_secret",
  pattern: new RegExp(String.raw`(${PROSE_LABEL})(${PROSE_SEPARATOR})(?!\[REDACTED)${NOT_A_MAIL_ADDRESS}` +
    String.raw`(?=${COLON_VALUE_CHARACTER}*[a-z])(?=${COLON_VALUE_CHARACTER}*\d)${COLON_VALUE_CHARACTER}{8,}${OPENED_STRING}`, "gi"),
  replacement: "$1$2[REDACTED:labeled_secret]",
};

// Signed links and a bare `key=<hex>` stay usable in what a person typed, so these are left out when
// placeholders are kept.
const STRICT_ONLY_RULES: readonly BuiltInRule[] = [
  {
    kind: "url_credentials",
    // Core's signed-parameter list; the lookahead keeps an earlier marker.
    pattern: new RegExp(String.raw`(?![?&][\w-]+=\[REDACTED)${SIGNED_QUERY_RE.source}`, SIGNED_QUERY_RE.flags),
    replacement: `$1[REDACTED:signed_query]`,
  },
  {
    kind: "labeled_secret",
    pattern: new RegExp(
      String.raw`(?<![A-Za-z0-9_-])(key)(\s*=\s*(?:${VALUE_OPENERS})?(?:\\?["'])?)[a-f0-9]{32,}(?![A-Za-z0-9_+/=-])`, "gi",
    ),
    replacement: `$1$2[REDACTED:labeled_secret]`,
  },
];

/**
 * Every rule this module applies, in order. Order matters: `private_key` must run before the
 * reused vendor patterns (inside {@link VENDOR_KEY_RULES}) so a full block keeps this
 * policy's private_key marker rather than the generic credential marker; `auth_header` must run
 * before the bare `bearer_token` rule so a header's own scheme+token is not ALSO caught by the
 * looser bare-token rule. The vendor key formats live in core, which the live-reply stream shares.
 */
const REDACTION_RULES: readonly BuiltInRule[] = [
  PRIVATE_KEY_RULE,
  ...DEEP_ASSIGNMENT_RULES,
  {
    kind: "auth_header",
    // Digest carries several quoted credentials; consume the complete list before the one-token
    // header rule can replace its prefix and leave the remaining parameters in chat or errors.
    pattern: DIGEST_AUTH_HEADER_RE,
    replacement: `$1$2$3[REDACTED:auth_header]`,
  },
  {
    kind: "auth_header",
    pattern: CUSTOM_SCHEME_VALUE_RE,
    replacement: `$1$2$3[REDACTED:auth_header]`,
  },
  {
    kind: "auth_header",
    // The value is ONE token after an optional known scheme, never the rest of the line — a
    // rest-of-line value would eat a trailing IP/cause in a message like `request failed
    // (Authorization: Bearer <tok>): connect ECONNREFUSED 10.0.4.7:443`.
    //
    // Split into two non-overlapping alternatives (scheme+value vs. no-scheme+value) rather than
    // one optional scheme group, for idempotency: with a single optional group, a second pass over
    // already-redacted text (`Authorization: Bearer [REDACTED:auth_header]`) would fail the
    // `(?!\[REDACTED)` lookahead on the "with scheme" attempt, backtrack the optional group away,
    // and then match the bare word "Bearer" itself as the "value" — corrupting already-redacted
    // text. The second alternative explicitly refuses a scheme keyword followed by whitespace
    // or a value terminator, so when the first alternative's lookahead fails there is no fallback left to
    // backtrack into, and the whole rule correctly finds no match on a second pass.
    // Scheme names without a following value (including Markdown's `Authorization: Bearer`)
    // describe a header; they are not themselves credentials.
    pattern:
      AUTH_HEADER_VALUE_RE,
    replacement: `$1$2$3[REDACTED:auth_header]`,
  },
  {
    kind: "auth_header",
    pattern: new RegExp(
      String.raw`(?<![a-z0-9-])((?:set-)?cookie)(\s*[:=]\s*)${NOT_WRAPPED}${NOT_DEEP_QUOTED}(?!\[REDACTED)[^\s"'),;]+(?:;\s*[^\s"'),;]+)*${OPENED_STRING}`, "gi",
    ),
    replacement: `$1$2[REDACTED:auth_header]`,
  },
  // A header listed flat, its name and then its value, as raw header lists hold it. A cookie value
  // must open with a `name=` pair, so that a list of header names stays readable.
  {
    kind: "auth_header",
    pattern: /(\\?["'](?:proxy-)?authorization\\?["']\s{0,64},\s{0,64}\\?["'](?:Bearer|Basic|Token|ApiKey)[ \t]+)(?!\[REDACTED)[^"'\\\r\n]+/gi,
    replacement: `$1[REDACTED:auth_header]`,
  },
  {
    kind: "auth_header",
    pattern: /(\\?["'](?:set-)?cookie\\?["']\s{0,64},\s{0,64}(\\?["']))(?=[^\s=;,"'\\]{1,128}=(?![=>]))(?:[^\\"'\r\n]+|\\(?!["'])|(?!\2)["'])+/gi,
    replacement: `$1[REDACTED:auth_header]`,
  },
  {
    kind: "url_credentials",
    // Host, port, IP and path all stay — only the userinfo before `@` is replaced. The password class
    // ADMITS `@` and backtracks to the LAST one before the authority ends (2026-09-16 security
    // review): a password that was never percent-encoded — `postgres://u:p@ss4@host/db` — otherwise
    // matched only up to its FIRST `@`, leaving the tail (`ss4`) of the password in the output.
    // `?` is excluded so a query string's own `@` cannot drag the match past the authority.
    // Find the delimiter before checking the original scheme grammar. Starting at each word
    // boundary rescans long dashed runs quadratically; delimiter-first checks disjoint runs once.
    // The scheme stays outside the replacement, including suffixes after malformed prefixes.
    // The user may be empty (`redis://:pw@host`). The last form is a password holding a raw `/`, `?`
    // or `#`: a port is only digits, and the bounded length keeps each start cheap.
    pattern: /:\/\/(?<=\b[a-z][a-z0-9+.-]*:\/\/)(?!\[REDACTED)(?:[^\s/@:#"'<>\x60,;]+(?::[^\s/?#"'<>\x60]*)?@|:[^\s/?#"'<>\x60]+@|[^\s/?@:#"'<>\x60,;]*:(?!\d{1,5}(?![^\s/?#"'<>]))[^\s@"'<>\x60]{1,256}@)/gi,
    replacement: "://[REDACTED:url_credentials]@",
  },
  // Scheme-relative and JSON-escaped addresses. A password is required, so a `//` comment that only
  // names a mail address stays.
  {
    kind: "url_credentials",
    pattern: /(?<![\\/])(?!(?<=:)\/\/)((?:\\?\/){2})(?!\[REDACTED)[^\s\\/@:#?"'<>\x60,;]*:[^\s\\/?#@"'<>\x60]+@/g,
    replacement: "$1[REDACTED:url_credentials]@",
  },
  // The same userinfo in a percent-encoded address.
  {
    kind: "url_credentials",
    pattern: /(%2F%2F)(?!\[REDACTED)(?:(?!%(?:2F|3F|23|3A|40))[^\s/?#&"'<>])*%3A(?:(?!%(?:2F|3F|23|40))[^\s/?#&"'<>])+(%40)/gi,
    replacement: "$1[REDACTED:url_credentials]$2",
  },
  /** {@link SECRET_SHAPE_PATTERNS} reused for redaction — see this file's header. Each vendor pattern is
   *  wrapped in the same `RedactionRule` shape as every rule below, so the loop in
   *  {@link redactSecretShapes} treats them identically. */
  ...VENDOR_KEY_RULES,
  {
    kind: "bearer_token",
    // Bare scheme outside a header line. The value must be at least 16 characters AND contain a
    // digit, so ordinary prose ("Bearer token", "Basic authentication is not supported") is
    // untouched.
    pattern: /\b(Bearer|Basic|Token)\s+(?!\[REDACTED)(?=[A-Za-z0-9._~+/=:-]*\d)[A-Za-z0-9._~+/=:-]{16,}/g,
    replacement: `$1 [REDACTED:bearer_token]`,
  },
  ...ASSIGNMENT_RULES,
  {
    kind: "labeled_secret",
    // JSON form: `"label":"value"`.
    pattern: new RegExp(`"(${LABELED_SECRET_LABELS})"(\\s*:\\s*)"(?!\\[REDACTED)[^"]+"`, "gi"),
    replacement: `"$1"$2"[REDACTED:labeled_secret]"`,
  },
  {
    kind: "labeled_secret",
    // Multi-word quoted keys can hold credentials too; translated phrases with spaces stay prose.
    pattern: new RegExp(
      String.raw`(["'])((?:[A-Za-z0-9_-]{1,32}[ \t]+){1,6}(?:${LABELED_SECRET_LABELS}))\1(\s*:\s*)(["'])(?!\[REDACTED)[^\s"'\\]{12,}\4`,
      "gi",
    ),
    replacement: `$1$2$1$3$4[REDACTED:labeled_secret]$4`,
  },
  COLON_ASSIGNMENT_RULE,
  {
    kind: "labeled_secret",
    // Query-string form: `?key=value` / `&token=value`.
    pattern: new RegExp(
      String.raw`([?&](?:key|api_key|api-key|token|access_token|sig|signature)=|[?&#](?:(?:activation|authorization|auth|device|user|recovery)[._-]?)?code=)` +
        String.raw`${NOT_WRAPPED}(?!\[REDACTED)[^&#\s"']+${OPENED_STRING}`, "gi",
    ),
    replacement: `$1[REDACTED:labeled_secret]`,
  },
  ...SESSION_RULES,
  ...STRICT_ONLY_RULES,
];

const REQUEST_CREDENTIAL_KINDS: ReadonlySet<string> = new Set(["auth_header", "url_credentials"]);

/** Only the auth header and URL userinfo rules, for a caller with its own looser assignment rules
 * that must keep its other output unchanged. O(r*n), as {@link redactSecretShapes}. */
export function redactRequestCredentials({ text }: { text: string }, _optional: Record<string, never> = {}): SecretRedaction {
  const rules = REDACTION_RULES.filter(rule => REQUEST_CREDENTIAL_KINDS.has(rule.kind) && !STRICT_ONLY_RULES.includes(rule));
  return applyRedactionRules({ text, rules });
}

// These dotted vendor formats were already part of the opt-in code policy.
const CODE_VENDOR_RULES: readonly BuiltInRule[] = DOTTED_VENDOR_KEY_RULES;

/** Global copies of rule patterns, kept because code-aware masking applies every rule to every string
 * literal and building the patterns anew each time is slow. */
const globalPatterns = new WeakMap<RegExp, RegExp>();

function globalPattern(pattern: RegExp): RegExp {
  let copy = globalPatterns.get(pattern);
  if (!copy) globalPatterns.set(pattern, copy = new RegExp(pattern.source, withGlobalFlag(pattern.flags)));
  return copy;
}

function applyRedactionRules(
  { text, rules }: { text: string; rules: readonly (RedactionRule | BuiltInRule)[] },
  _options = {},
): SecretRedaction {
  let redactions = 0;
  let result = text;
  // Masking only puts markers inside values, so it never makes text match a `needs` it did not match before.
  const absent = new Set<RegExp>();
  const present = new Set<RegExp>();
  const lacks = (needs: RegExp): boolean => {
    if (!present.has(needs) && !absent.has(needs)) (needs.test(result) ? present : absent).add(needs);
    return absent.has(needs);
  };
  for (const rule of rules) {
    if ("needs" in rule && rule.needs && lacks(rule.needs)) continue;
    const pattern = globalPattern(rule.pattern);
    const mask = (...args: unknown[]): string => {
      redactions += 1;
      const match = args as readonly (string | undefined)[];
      const { replacement } = rule;
      // Built-ins only use numbered captures. An unmatched optional capture becomes empty.
      return typeof replacement === "string"
        ? replacement.replace(/\$(\d)/g, (_token, index: string) => match[Number(index)] ?? "")
        : replacement({ match });
    };
    const within = "within" in rule ? rule.within : undefined;
    result = within ? result.replace(within, part => part.replace(pattern, mask)) : result.replace(pattern, mask);
  }
  return { text: result, redactions };
}

/** JSON-safe rules for the default strict text policy. Pass these as data to the page function. */
export function pageSecretRedactionRules(
  _required: Record<string, never> = {},
  _optional: Record<string, never> = {},
): readonly PageRule[] {
  return REDACTION_RULES.map(({ pattern, replacement, within }) => ({
    source: pattern.source, flags: withGlobalFlag(pattern.flags), replacement,
    ...(within && { within: { source: within.source, flags: withGlobalFlag(within.flags) } }),
  }));
}

/**
 * Redact text inside a page before returning it to the caller. This function can be
 * passed directly to page.evaluate with rules from pageSecretRedactionRules.
 * Only rules from the trusted caller should be supplied.
 */
export function redactPageSecretText({ text, rules }: { text: string; rules: readonly PageRule[] }): string {
  // Page evaluation serializes this function alone, so every dependency must be an argument or a builtin.
  let result = text;
  for (const { source, flags, replacement, within } of rules) {
    const pattern = new RegExp(source, flags);
    result = within
      ? result.replace(new RegExp(within.source, within.flags), part => part.replace(pattern, replacement))
      : result.replace(pattern, replacement);
  }
  return result;
}

/** Shannon entropy in bits per Unicode code point. Callers own their detection thresholds. */
export function shannonEntropy({ content }: { readonly content: string }): number {
  const frequencies = new Map<string, number>();
  let symbols = 0;
  for (const char of content) {
    frequencies.set(char, (frequencies.get(char) ?? 0) + 1);
    symbols += 1;
  }
  let entropy = 0;
  for (const count of frequencies.values()) {
    const probability = count / symbols;
    entropy -= probability * Math.log2(probability);
  }
  return entropy;
}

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
  if (/^(SingleLineComment|MultiLineComment|HashbangComment)$/.test(token.type)) {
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

function redactCodeTokenContent(
  { content, literal, adjacentSecret, rules }: {
    content: string; literal: boolean; adjacentSecret: boolean; rules: readonly (RedactionRule | BuiltInRule)[];
  },
  _options = {},
): SecretRedaction {
  if (!content) return { text: content, redactions: 0 };
  const result = applyRedactionRules({ text: content, rules });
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
  if (/^(WhiteSpace|LineTerminatorSequence|SingleLineComment|MultiLineComment|HashbangComment)$/.test(token.type)) return;
  previous.push(token);
  if (previous.length > 4) previous.shift();
}

/** Only tokenizer-delimited static literal text and comments reach the existing strict policy.
 * Regexes, references and interpolation syntax never reach it; nested literals do.
 * O(r*n) time and O(n) space for fixed strict rule count r and source length n. */
function redactCodeLiterals(
  { source, rules, tokens }: {
    source: string; rules: readonly (RedactionRule | BuiltInRule)[]; tokens: Iterable<CodeToken>;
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
    const adjacentSecret = /^(StringLiteral|NoSubstitutionTemplate|TemplateHead)$/.test(token.type) &&
      hasSecretLiteralContext({ previous });
    rememberSignificantCodeToken({ previous, token });
    const span = codeTokenSpan({ token });
    if (!span) continue;

    const { start, end, literal } = span;
    const content = token.value.slice(start, end);
    const classified = literal ? decodeStaticLiteral({ content }) : content;
    const result = redactCodeTokenContent({ content: classified, literal, adjacentSecret, rules });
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
  const first = redactCodeLiterals({ source, rules, tokens: jsTokens(source, { jsx: true }) });
  // An unchanged script for which the first pass never entered JSX would tokenize the same way again.
  if (!first.usedJsx && first.redactions === 0 && !policy.additionalRules?.length) {
    return { text: first.text, redactions: 0 };
  }
  const second = redactCodeLiterals({ source: first.text, rules, tokens: jsTokens(first.text) });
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
export interface RedactionPolicy {
  /** Rules for caller-owned formats, applied after vendor/JWT rules and before bearer/labeled rules. Must be idempotent. */
  readonly additionalRules?: readonly RedactionRule[];
  /** Opt in only for code-file share scans; logs and arbitrary content must stay strict. */
  readonly codeAware?: boolean;
  /** Opt in only for content-addressed plugin package files: public code, docs and manifests whose
   *  field labels ("API token": "Token de API") and placeholders (`Authorization: Bearer <API_KEY>`)
   *  are not owner secrets. Applies vendor key formats, PEM, JWT and `additionalRules` only. */
  readonly vendorOnly?: boolean;
  /** Require whole identifiers for fixed-width access key IDs in chat. Diagnostic scans still
   * mask these shapes inside larger strings, where they may be concatenated with other fields. */
  readonly wholeAccessKeyIds?: boolean;
  /** Opt in only for text a person reads back as they wrote it: a bare `password={pwd}` template,
   *  quoted or not, stays. Logs, saved errors and exports stay strict. Applies to the default scan only. */
  readonly keepPlaceholders?: boolean;
  /** Use prose-aware labels for conversational text. */
  readonly preserveProse?: boolean;
}

const WHOLE_ACCESS_KEY_RULES: ReadonlyMap<RegExp, (typeof VENDOR_KEY_RULES)[number]> = new Map(
  VENDOR_KEY_RULES.filter(rule => rule.prefixes.some(prefix => prefix === "AKIA" || prefix === "ASIA")).map(rule => [rule.pattern, {
    ...rule, pattern: new RegExp(String.raw`(?<!\w)(?:${rule.pattern.source})(?!\w)`, rule.pattern.flags),
  }] as const),
);

function textRules(policy: RedactionPolicy): readonly BuiltInRule[] {
  const builtIn = policy.keepPlaceholders
    ? REDACTION_RULES.filter(rule => !STRICT_ONLY_RULES.includes(rule))
      .map(rule => PLACEHOLDER_KEEPING_RULES[ASSIGNMENT_RULES.indexOf(rule)]
        ?? PLACEHOLDER_KEEPING_SESSION_RULES[SESSION_RULES.indexOf(rule)] ?? rule)
    : REDACTION_RULES;
  // The conversational rule must run before the general colon rule so it owns the complete value.
  const selected = policy.preserveProse ? builtIn.flatMap(rule => rule === COLON_ASSIGNMENT_RULE
    ? [PROSE_CREDENTIAL_RULE, PROSE_FALLBACKS.get(rule)!]
    : [PROSE_FALLBACKS.get(rule) ?? rule]) : builtIn;
  if (!policy.wholeAccessKeyIds) return selected;
  return selected.map(rule => WHOLE_ACCESS_KEY_RULES.get(rule.pattern) ?? rule);
}

// Context rules guess from labels/headers/prose; on public package files they only produce false
// positives, while a pasted provider key still has a provider shape.
const CONTEXT_RULE_KINDS: ReadonlySet<string> = new Set(["auth_header", "url_credentials", "bearer_token", "labeled_secret"]);

/** Redacts credential values with a required policy; returns text and replacement count. */
export function redactSecretShapes({ text, policy }: { text: string; policy: RedactionPolicy }): SecretRedaction {
  if (text.length === 0) return { text, redactions: 0 };

  if (policy.vendorOnly) {
    const vendorRules = REDACTION_RULES.filter(rule => !CONTEXT_RULE_KINDS.has(rule.kind));
    return applyRedactionRules({ text, rules: [...vendorRules, ...CODE_VENDOR_RULES, ...(policy.additionalRules ?? [])] });
  }

  if (policy.codeAware) return redactCode({ source: text, policy });
  return applyRedactionRules({ text, rules: strictRedactionRules(policy) });
}

function strictRedactionRules(policy: RedactionPolicy): readonly (RedactionRule | BuiltInRule)[] {
  // Preserve the original policy slot: vendor/JWT matches take precedence over host formats.
  const builtIn = textRules(policy);
  const applicationRuleSlot = builtIn.findIndex(rule => rule.kind === "bearer_token");
  return [
    ...builtIn.slice(0, applicationRuleSlot),
    ...(policy.additionalRules ?? []),
    ...builtIn.slice(applicationRuleSlot),
  ];
}

// Preserve the public scanner vocabulary while core owns the single pattern catalog.
export { SECRET_SHAPE_PATTERNS as SECRET_PATTERNS, PEM_PATTERN_NAME } from "@jini-ai/core/redaction";
