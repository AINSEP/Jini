// The label=value and header rules of the secret-only policy. `rules.ts` puts them in order.
import { VALUE_OPENERS } from "../redaction.js";
import {
  AUTH_HEADER_NAMES, AUTH_QUOTED_STARTS, AUTH_SCHEMES, BRACKET_STARTS, CAMEL_CLOSED, CAMEL_NAME, COOKIE_KEY_START,
  LABELED_SECRET_LABELS, LISTED_STARTS, LISTED_STRING, OBJECT_START, SESSION_START, WHOLE_NAME, WRAPPED_STARTS, type NamedStart,
} from "./names.js";
import type { BuiltInRule } from "./types.js";
import { NOT_DEEP_QUOTED, OPENED_STRING } from "./values.js";

// Parts of the auth-header rule below. The separator's optional quote now carries its own trailing
// space run (`\s*(?:["']\s*)?` matches exactly what `\s*["']?\s*` did) so two adjacent `\s*` runs no
// longer backtrack against each other across long whitespace.
// A quoted value inside brackets (`={"x"}`, `: ["x"]`) belongs to the wrapped rules, so every rule that
// would stop at its quote skips it.
export const NOT_WRAPPED = String.raw`(?!(?<=[:=]\s{0,64})${VALUE_OPENERS}\\*["'])`;
const AUTH_VALUE = String.raw`${NOT_WRAPPED}${NOT_DEEP_QUOTED}(?!\[REDACTED)(?:(?!\x60(?=[\s"'.,);]|$))(?!\\["'])[^\s"'),;])+${OPENED_STRING}`;
// A custom header carrying an explicit HTTP auth scheme supplies credential context even when
// its name is otherwise opaque. Generic headers with bare values still use the name allowlist.
const SCHEME_HEADER_NAMES = String.raw`(?:proxy-)?authorization|api-key|x-[a-z0-9]+(?:-[a-z0-9]+)*`;
const SCHEME_HEADER = String.raw`(?<![a-z0-9-])(${SCHEME_HEADER_NAMES})(\s*(?:\\?["']\s*)?[:=]\s*(?:\\?["'])?)`;
const DIGEST_PARAMETER = String.raw`[\w-]+[ \t]*=[ \t]*(?:${LISTED_STRING}|[^\s"'\\,;}]+)`;
export const DIGEST_AUTH_HEADER_RE = new RegExp(
  String.raw`${SCHEME_HEADER}(Digest[ \t]+)${DIGEST_PARAMETER}(?:[ \t]*,[ \t]*${DIGEST_PARAMETER})*`, 'gi',
);
export const CUSTOM_SCHEME_VALUE_RE = new RegExp(
  String.raw`${SCHEME_HEADER}((?:Basic|Bearer|Token|ApiKey)[ \t]+)${AUTH_VALUE}`, 'gi',
);
export const AUTH_HEADER_VALUE_RE = new RegExp(
  String.raw`(?<![a-z0-9-])(${AUTH_HEADER_NAMES})(\s*(?:\\?["']\s*)?[:=]\s*(?:\\?["'])?)` +
    String.raw`(?:((?:${AUTH_SCHEMES})\s+)${AUTH_VALUE}|(?!(?:${AUTH_SCHEMES})(?:\s|\\?["']|[\x60),;]|$))${AUTH_VALUE})`,
  "gi",
);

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
    replacement: "$1$2$3[REDACTED:labeled_secret]" + (within ? `$${closing}` : ""),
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
export const DEEP_ASSIGNMENT_RULES = quotedAssignmentRules("", {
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
export const ASSIGNMENT_RULES = assignmentRules(STRICT_KEEP);
export const PLACEHOLDER_KEEPING_RULES = assignmentRules(PLACEHOLDER_KEEP);

// A session name takes any value, so it runs after every other assignment rule: taking a following
// label (`session: api_key: x`) first would leave that label's value in view. For the same reason
// a value that is only the next session label is left for that label's own match.
function sessionRules(keep: typeof STRICT_KEEP): readonly BuiltInRule[] {
  const notNextLabel = String.raw`(?![\w.-]{0,64}session\s{0,8}[:=](?=[\s"']))`;
  return [assignmentRule(keep.bare + notNextLabel, SESSION_START), ...quotedAssignmentRules(keep.quoted, SESSION_START)];
}
export const SESSION_RULES = sessionRules(STRICT_KEEP);
export const PLACEHOLDER_KEEPING_SESSION_RULES = sessionRules(PLACEHOLDER_KEEP);
