/** Credential-shape vocabulary for secret-only redaction; no I/O or host dependencies. */

export interface SecretShapePattern {
  readonly name: string;
  readonly pattern: RegExp;
}

// Named once and reused (by SECRET_SHAPE_PATTERNS here and by the guard's ALLOWLIST) rather than repeated
// as a literal in multiple places.
export const PEM_PATTERN_NAME = "PEM private key block";

const PRIVATE_KEY_HEADER = /-----BEGIN ([A-Z ]*)PRIVATE KEY-----/;
// Consume the body before any token/label rule can erase the delimiters. A missing footer
// masks through EOF; a different key type's footer cannot close this block.
const PRIVATE_KEY_BLOCK = /-----BEGIN ([A-Z ]*)PRIVATE KEY-----[\s\S]*?(?:-----END \1PRIVATE KEY-----|$)/;

// Share data between static scans and runtime redactors without importing a CLI entry point:
// top-level argv/path handling in a scanner can crash a daemon that imports it. Keeping the
// vocabulary dependency-free also avoids making core redaction depend on feature code.
// Match each vendor's actual alphabet. Fixed-length patterns need lookaround boundaries so a
// credential-shaped substring of a longer inert value is not mistaken for a complete secret.
export const SECRET_SHAPE_PATTERNS: readonly SecretShapePattern[] = [
  { name: "Google API key (AIza)", pattern: /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])/ },
  { name: "Anthropic API key (sk-ant-)", pattern: /(?<![A-Za-z0-9_-])sk-ant-[A-Za-z0-9_-]{90,}/ },
  { name: "generic sk- secret key (OpenAI-shaped)", pattern: /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9]{40,}/ },
  { name: "GitHub personal access token (classic, ghp_)", pattern: /(?<!\w)ghp_\w{36}(?!\w)/ },
  { name: "GitHub OAuth token (gho_)", pattern: /(?<!\w)gho_\w{36}(?!\w)/ },
  { name: "GitHub fine-grained PAT", pattern: /(?<!\w)github_pat_\w{80,}/ },
  { name: "npm access token", pattern: /(?<!\w)npm_\w{36}(?!\w)/ },
  { name: "Slack token", pattern: /(?<![A-Za-z0-9-])xox[baprs]-[A-Za-z0-9-]{12,}/ },
  { name: "AWS access key ID", pattern: /(?<![0-9A-Z])AKIA[0-9A-Z]{16}(?![0-9A-Z])/ },
  { name: "Fastmail app password (fm2_)", pattern: /(?<![A-Za-z0-9+/=])fm2_[A-Za-z0-9+/=]{20,}/ },
  { name: PEM_PATTERN_NAME, pattern: PRIVATE_KEY_BLOCK },
];

/**
 * Suppress PEM bodies across complete, ordered text lines before other redactors run.
 * @param _required No ambient state; create one instance per framed output stream.
 * @param _options Reserved optional policy inputs.
 * @returns A line redactor and an EOF reset. Call reset after flushing the final line so a
 * replacement child cannot inherit an unterminated block. Does not frame raw chunks or do I/O.
 * @complexity O(n) per line; O(h) retained state for the open header's key type of length h.
 * @example const keys = createPrivateKeyLineRedactor({}, {}); keys.redact({ text: line }, {});
 */
export function createPrivateKeyLineRedactor(_required: Record<string, never>, _options = {}): {
  redact(required: { text: string }, optional?: Record<string, never>): string;
  reset(required: Record<string, never>, optional?: Record<string, never>): void;
} {
  let footer: string | undefined;
  return {
    redact({ text }, _optional = {}) {
      let remaining = text;
      let out = '';
      while (remaining) {
        if (footer !== undefined) {
          const end = remaining.indexOf(footer);
          if (end === -1) return out;
          remaining = remaining.slice(end + footer.length);
          footer = undefined;
        }
        const header = PRIVATE_KEY_HEADER.exec(remaining);
        if (!header) return out + remaining;
        out += remaining.slice(0, header.index) + '[REDACTED:credential]';
        footer = `-----END ${header[1]}PRIVATE KEY-----`;
        remaining = remaining.slice(header.index + header[0].length);
      }
      return out;
    },
    reset(_input, _optional = {}) { footer = undefined; },
  };
}

/** Broad token shapes for agent-failure text; consumers retain their plain [REDACTED] pipeline. */
const AGENT_FAILURE_TOKEN_SHAPES: readonly RegExp[] = [
  /AIza[\w-]+/, // Google API key
  /AQ\.[\w.\/-]+/, // AI Studio key
  /sk-[\w.-]+/, // OpenAI-style secret key
  /gh[pousr]_\w+/, // GitHub token
  /github_pat_\w+/, // GitHub fine-grained token
  /ya29\.[\w.-]+/, // Google OAuth access token
  /eyJ[\w-]+\.[\w-]+(?:\.[\w-]+)?/, // JWT
];
export const AGENT_FAILURE_SECRET_SHAPE_RE = new RegExp(`\\b(?:${AGENT_FAILURE_TOKEN_SHAPES.map((shape) => shape.source).join('|')})`, 'g');
