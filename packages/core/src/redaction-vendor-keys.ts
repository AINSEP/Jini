/** Provider key formats recognized by shape alone, with no label or header context. Shared by the
 * batch vendor-only redactors and the vendor-key stream, so there is one list. */
import { PRIVATE_KEY_BLOCK_SOURCE } from './private-key-shape.js';
import { SECRET_SHAPE_PATTERNS, PEM_PATTERN_NAME } from './secret-shapes.js';

export interface VendorKeyRule {
  readonly kind: string;
  readonly pattern: RegExp;
  readonly replacement: string;
  /** The literal starts of every match. The stream holds text only from one of these (or part of one). */
  readonly prefixes: readonly string[];
}

/**
 * Applied first, so no later rule can erase a block's delimiters. Another key type's END line does
 * not close a block; with no END line only the key-like content after the header is masked.
 */
export const PRIVATE_KEY_RULE: VendorKeyRule = {
  kind: 'private_key',
  pattern: new RegExp(PRIVATE_KEY_BLOCK_SOURCE, 'g'),
  replacement: '[REDACTED:private_key]',
  prefixes: ['-----BEGIN '],
};

const SHAPE_PREFIXES: Readonly<Record<string, readonly string[]>> = {
  'Google API key (AIza)': ['AIza'],
  'Anthropic API key (sk-ant-)': ['sk-ant-'],
  'generic sk- secret key (OpenAI-shaped)': ['sk-'],
  'GitHub personal access token (classic, ghp_)': ['ghp_'],
  'GitHub OAuth token (gho_)': ['gho_'],
  'GitHub fine-grained PAT': ['github_pat_'],
  'npm access token': ['npm_'],
  'Slack token': ['xoxb-', 'xoxa-', 'xoxp-', 'xoxr-', 'xoxs-'],
  'AWS access key ID': ['AKIA'],
  'Fastmail app password (fm2_)': ['fm2_'],
};

const SHAPE_RULES: readonly VendorKeyRule[] = SECRET_SHAPE_PATTERNS
  .filter(({ name }) => name !== PEM_PATTERN_NAME)
  .map(({ name, pattern }) => {
    const prefixes = SHAPE_PREFIXES[name];
    // A shape with no listed start would be silently missed by the stream.
    if (!prefixes) throw new Error(`No literal prefix is listed for the secret shape "${name}" (ERR_VENDOR_KEY_PREFIX_MISSING)`);
    return { kind: 'credential', pattern: new RegExp(pattern.source, `${pattern.flags}g`), replacement: '[REDACTED:credential]', prefixes };
  });

function rule(kind: string, pattern: RegExp, prefixes: readonly string[]): VendorKeyRule {
  return { kind, pattern, replacement: `[REDACTED:${kind}]`, prefixes };
}

/** Vendor token formats, in the order they apply. Every match lies inside one run of `A-Za-z0-9_.+/=-`;
 * the stream relies on that, so a new format outside this alphabet needs the stream changed too. */
export const VENDOR_KEY_RULES: readonly VendorKeyRule[] = [
  // Ahead of the shared shapes, whose `sk-` entry also matches these, so the match keeps this kind.
  rule('openai_key', /(?<![A-Za-z0-9-])sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}/g, ['sk-']),
  ...SHAPE_RULES,
  rule('stripe_key', /(?<![A-Za-z0-9])(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{16,}/g, ['sk_live_', 'sk_test_', 'rk_live_', 'rk_test_']),
  rule('stripe_key', /(?<![A-Za-z0-9])whsec_[A-Za-z0-9]{24,}/g, ['whsec_']),
  // Covers `ghs_`/`ghu_`/`ghr_` and lengths the exact-length SECRET_SHAPE_PATTERNS entries miss.
  rule('github_token', /(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{30,}/g, ['ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_']),
  // SECRET_SHAPE_PATTERNS' own `sk-ant-` entry needs 90+ trailing characters, which is right for the
  // repo-wide static check (a committed key is whole) but wrong here (2026-09-16 security review):
  // an upstream 401 often echoes a TRUNCATED key, and `sk-[A-Za-z0-9]{40,}` cannot cover it either
  // because `sk-ant-api03-` carries hyphens. The prefix alone is specific enough at this length.
  rule('anthropic_key', /(?<![A-Za-z0-9-])sk-ant-[A-Za-z0-9_-]{20,}/g, ['sk-ant-']),
  rule('google_api_key', /(?<![A-Za-z0-9_.-])AQ\.[A-Za-z0-9_-]{20,}/g, ['AQ.']),
  rule('aws_access_key', /(?<![0-9A-Z])ASIA[0-9A-Z]{16}(?![0-9A-Z])/g, ['ASIA']),
  rule('jwt', /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, ['eyJ']),
];

/** Dotted vendor formats, applied after {@link VENDOR_KEY_RULES}. */
export const DOTTED_VENDOR_KEY_RULES: readonly VendorKeyRule[] = [
  rule('google_oauth', /ya29\.[\w-]{20,}/g, ['ya29.']),
  rule('sendgrid_key', /SG\.[\w-]{16,}\.[\w-]{16,}/g, ['SG.']),
];

export const ALL_VENDOR_KEY_RULES: readonly VendorKeyRule[] = [PRIVATE_KEY_RULE, ...VENDOR_KEY_RULES, ...DOTTED_VENDOR_KEY_RULES];

/**
 * Masks every vendor-shaped key and private key block; labels, headers and prose are left alone.
 * @param required The complete text. @returns The redacted text.
 * @complexity O(r*n) for r fixed rules.
 * @example redactVendorKeys({ text: 'use AKIAABCDEFGHIJKLMNOP' }); // 'use [REDACTED:credential]'
 */
export function redactVendorKeys({ text }: { text: string }, _optional: Record<string, never> = {}): string {
  return ALL_VENDOR_KEY_RULES.reduce((result, { pattern, replacement }) => result.replace(pattern, replacement), text);
}
