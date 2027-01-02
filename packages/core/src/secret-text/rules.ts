import { PRIVATE_KEY_RULE, VENDOR_KEY_RULES, DOTTED_VENDOR_KEY_RULES, SIGNED_QUERY_RE, VALUE_OPENERS } from "../redaction.js";
import {
  ASSIGNMENT_RULES, AUTH_HEADER_VALUE_RE, CUSTOM_SCHEME_VALUE_RE, DEEP_ASSIGNMENT_RULES, DIGEST_AUTH_HEADER_RE, NOT_WRAPPED,
  PLACEHOLDER_KEEPING_RULES, PLACEHOLDER_KEEPING_SESSION_RULES, SESSION_RULES,
} from "./assignments.js";
import { LABELED_SECRET_LABELS } from "./names.js";
import type { BuiltInRule, PageRule, RedactionPolicy, RedactionRule, SecretRedaction } from "./types.js";
import { COLON_ASSIGNMENT_RULE, KEEP_PROSE, NOT_DEEP_QUOTED, OPENED_STRING, PROSE_CREDENTIAL_RULE } from "./values.js";

// Paths and network addresses are useful failure diagnostics and are not credential values.
// Share the vendor credential catalog so adding a vendor cannot leave a second redaction list stale.
/** Secret-only error-display policy. Preserves paths, network addresses, emails, timestamps,
 * tool IDs and ordinary prose. Ordered rules are idempotent; product formats come from policy. */

/** Adds the `g` flag when a source pattern (e.g. a caller's rule, authored for a
 *  single `RegExp.exec` caller) does not already carry it — `String.replace` only replaces every
 *  match when the pattern is global. Mirrors `secret-scan-guard.ts`'s own `scanTextForSecrets`. */
function withGlobalFlag(flags: string): string {
  return flags.includes("g") ? flags : `${flags}g`;
}

const PROSE_FALLBACKS: ReadonlyMap<BuiltInRule, BuiltInRule> = new Map(
  [COLON_ASSIGNMENT_RULE, SESSION_RULES[0]!, PLACEHOLDER_KEEPING_SESSION_RULES[0]!].map(rule => [rule, {
    ...rule, pattern: new RegExp(KEEP_PROSE + rule.pattern.source, rule.pattern.flags),
  }]),
);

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
export const REDACTION_RULES: readonly BuiltInRule[] = [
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
    pattern: new RegExp(
      String.raw`(\\?["'](?:set-)?cookie\\?["']\s{0,64},\s{0,64}(\\?["']))(?=[^\s=;,"'\\]{1,128}=(?![=>]))` +
        String.raw`(?:[^\\"'\r\n]+|\\(?!["'])|(?!\2)["'])+`, "gi",
    ),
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
    pattern: new RegExp(
      String.raw`://(?<=\b[a-z][a-z0-9+.-]*://)(?!\[REDACTED)(?:[^\s/@:#"'<>\x60,;]+(?::[^\s/?#"'<>\x60]*)?@` +
        String.raw`|:[^\s/?#"'<>\x60]+@` +
        String.raw`|[^\s/?@:#"'<>\x60,;]*:(?!\d{1,5}(?![^\s/?#"'<>]))[^\s@"'<>\x60]{1,256}@)`, "gi",
    ),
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

/** Global copies of rule patterns, kept because code-aware masking applies every rule to every string
 * literal and building the patterns anew each time is slow. */
const globalPatterns = new WeakMap<RegExp, RegExp>();

function globalPattern(pattern: RegExp): RegExp {
  let copy = globalPatterns.get(pattern);
  if (!copy) {
    copy = new RegExp(pattern.source, withGlobalFlag(pattern.flags));
    globalPatterns.set(pattern, copy);
  }
  return copy;
}

function applyRule({ text, rule }: { text: string; rule: RedactionRule | BuiltInRule }): SecretRedaction {
  let redactions = 0;
  const pattern = globalPattern(rule.pattern);
  // Most rules find nothing in most strings, and a search costs far less than a replace that changes nothing.
  pattern.lastIndex = 0;
  if (!pattern.test(text)) return { text, redactions: 0 };
  pattern.lastIndex = 0;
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
  const result = within ? text.replace(within, part => part.replace(pattern, mask)) : text.replace(pattern, mask);
  return { text: result, redactions };
}

export function applyRedactionRules(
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
    const masked = applyRule({ text: result, rule });
    result = masked.text;
    redactions += masked.redactions;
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

export function strictRedactionRules(policy: RedactionPolicy): readonly (RedactionRule | BuiltInRule)[] {
  // Preserve the original policy slot: vendor/JWT matches take precedence over host formats.
  const builtIn = textRules(policy);
  const applicationRuleSlot = builtIn.findIndex(rule => rule.kind === "bearer_token");
  return [
    ...builtIn.slice(0, applicationRuleSlot),
    ...(policy.additionalRules ?? []),
    ...builtIn.slice(applicationRuleSlot),
  ];
}

// Context rules guess from labels/headers/prose; on public package files they only produce false
// positives, while a pasted provider key still has a provider shape.
const CONTEXT_RULE_KINDS: ReadonlySet<string> = new Set(["auth_header", "url_credentials", "bearer_token", "labeled_secret"]);

// These dotted vendor formats were already part of the opt-in code policy.
export const CODE_VENDOR_RULES: readonly BuiltInRule[] = DOTTED_VENDOR_KEY_RULES;

/** The plain-text scan: every caller but a code-file share scan, which tokenizes first. */
export function redactSecretText({ text, policy }: { text: string; policy: Omit<RedactionPolicy, "codeAware"> }): SecretRedaction {
  if (text.length === 0) return { text, redactions: 0 };

  if (policy.vendorOnly) {
    const vendorRules = REDACTION_RULES.filter(rule => !CONTEXT_RULE_KINDS.has(rule.kind));
    return applyRedactionRules({ text, rules: [...vendorRules, ...CODE_VENDOR_RULES, ...(policy.additionalRules ?? [])] });
  }

  return applyRedactionRules({ text, rules: strictRedactionRules(policy) });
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
