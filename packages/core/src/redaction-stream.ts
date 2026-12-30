import { createExactRedactionStream } from './redaction-stream-exact.js';
import { createLineRedactionStream } from './redaction-stream-lines.js';
import { chainRedactors, createVendorKeyStream } from './redaction-stream-vendor.js';
import { redactSecrets } from './redact.js';
import type { SecretRedactionOptions } from './redaction-patterns.js';

const DEFAULT_MAX_HOLD = 4096;

export interface StreamingRedactionOptions extends SecretRedactionOptions {
  /** Maximum unresolved input in UTF-16 code units. Defaults to 4096. */
  maxHold?: number;
  /**
   * Line mode, for output that may never end (a long-running process's stderr). Each finished line
   * is redacted and returned by the push that completes it, and flush returns the unfinished one.
   * maxHold then bounds each line: a longer one keeps its start, followed by `[cut]`, and the
   * stream carries on with the next line. Private key blocks and multi-line exactSecrets are still
   * masked. Other rules see one line at a time, so a label and its value on different lines, or an
   * extraPatterns match across lines, is not caught.
   */
  lines?: boolean;
  /**
   * Vendor-key mode, for live replies: masks provider key shapes and private key blocks (the same
   * result as redactVendorKeys) and returns text from push as soon as it cannot be part of one.
   * maxHold bounds one candidate: a longer one becomes a marker, its remainder is dropped, and the
   * stream resumes. A private key header with no key content after it is released. May be combined with
   * exactSecrets; label, header and PII rules do not run.
   */
  vendorKeys?: boolean;
}

export interface StreamingRedactor {
  push(delta: string): string;
  flush(): string;
}

function invalidOption(message: string): never {
  throw Object.assign(new TypeError(message), { code: 'ERR_INVALID_REDACTION_OPTIONS' });
}

function holdLimit(options: StreamingRedactionOptions): number {
  const limit = options.maxHold === undefined ? DEFAULT_MAX_HOLD : options.maxHold;
  if (!Number.isSafeInteger(limit) || limit < 1) {
    invalidOption('maxHold must be a positive safe integer');
  }
  return limit;
}

function validatePolicy(options: StreamingRedactionOptions): void {
  const policy = options.policy;
  if (policy !== undefined && policy !== 'conservative' && policy !== 'aggressive' && policy !== 'exact-only') {
    invalidOption('policy must be conservative, aggressive, or exact-only');
  }
  if (options.marker !== undefined && typeof options.marker !== 'string') {
    invalidOption('marker must be a string');
  }
  if (options.lines !== undefined && typeof options.lines !== 'boolean') {
    invalidOption('lines must be a boolean');
  }
  validateVendorMode(options);
}

function validateVendorMode(options: StreamingRedactionOptions): void {
  if (options.vendorKeys === undefined || options.vendorKeys === false) return;
  if (options.vendorKeys !== true) invalidOption('vendorKeys must be a boolean');
  const unsupported = (['lines', 'policy', 'redactPii', 'diagnosticToolIds', 'extraPatterns'] as const)
    .filter(name => options[name] !== undefined);
  if (unsupported.length > 0) invalidOption(`vendorKeys cannot be combined with ${unsupported.join(', ')}`);
}

function validateRules(options: StreamingRedactionOptions): void {
  const { redactPii, diagnosticToolIds, exactSecrets, extraPatterns } = options;
  validatePiiPolicy(redactPii);
  if (diagnosticToolIds !== undefined && !isRuleList(diagnosticToolIds, value => typeof value === 'string')) {
    invalidOption('diagnosticToolIds must be an array of strings');
  }
  if (exactSecrets !== undefined && !isRuleList(exactSecrets, value => value == null || typeof value === 'string')) {
    invalidOption('exactSecrets must be an array of strings or nullish values');
  }
  if (extraPatterns !== undefined && !isRuleList(extraPatterns, isNamedPattern)) {
    invalidOption('extraPatterns must be an array of named regular expressions');
  }
}

function validatePiiPolicy(policy: SecretRedactionOptions['redactPii']): void {
  if (policy === undefined || typeof policy === 'boolean' || policy === 'cards-only') return;
  invalidOption('redactPii must be a boolean or cards-only');
}

function isRuleList(value: unknown, valid: (element: unknown) => boolean): boolean {
  return Array.isArray(value) && Array.from(value).every(valid);
}

function isNamedPattern(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return false;
  const pattern = value as { name?: unknown; regex?: unknown };
  return typeof pattern.name === 'string' && pattern.regex instanceof RegExp;
}

/**
 * Applies the batch redaction policy to ordered text deltas. Use one instance per stream and
 * concatenate the returns from push and the final flush. A repeated flush returns an empty string.
 *
 * Exact-only releases resolved text during push. It retains up to one additional UTF-16 code unit
 * to resolve a split surrogate pair. At maxHold it emits the exact-secret marker (or its configured
 * replacement) and suppresses the unresolved match until it can resume at a safe boundary.
 *
 * Streams that stay below maxHold match redactSecrets on the original text. Context-sensitive
 * policies can depend on the entire input, so their text remains unresolved until EOF. At maxHold the
 * stream emits one redaction marker, discards its buffer, and suppresses output through EOF
 * because a safe resumption point cannot be established for every supported pattern.
 */
export function createStreamingRedactor(options: StreamingRedactionOptions = {}): StreamingRedactor {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    invalidOption('options must be an object');
  }
  validatePolicy(options);
  validateRules(options);
  const limit = holdLimit(options);
  return closeOnFlush(selectRedactor(options, limit));
}

function selectRedactor(options: StreamingRedactionOptions, limit: number): StreamingRedactor {
  if (options.lines === true) return createLineRedactionStream(snapshotRules(options), limit);
  if (options.vendorKeys === true) return createVendorStages(options, limit);
  // Exact-only has finite literal rules and can prove when input is safe to release.
  return options.policy === 'exact-only'
    ? createExactRedactionStream(options, limit)
    : createBufferedRedactor(snapshotRules(options), limit);
}

function createVendorStages(options: StreamingRedactionOptions, limit: number): StreamingRedactor {
  const vendor = createVendorKeyStream(limit);
  return options.exactSecrets?.length ? chainRedactors(createExactRedactionStream(options, limit), vendor) : vendor;
}

/** Fix the policy for the lifetime of the stream, including caller-owned rule arrays. */
function snapshotRules(options: SecretRedactionOptions): SecretRedactionOptions {
  return {
    ...options,
    exactSecrets: [...options.exactSecrets ?? []],
    diagnosticToolIds: [...options.diagnosticToolIds ?? []],
    extraPatterns: options.extraPatterns?.map(({ name, regex }) => ({ name, regex: new RegExp(regex) })) ?? [],
  };
}

function closeOnFlush(redactor: StreamingRedactor): StreamingRedactor {
  let open: StreamingRedactor | undefined = redactor;
  return {
    push(delta) {
      // Finalizing the stream also finalizes all of its match boundaries.
      if (open === undefined) throw Object.assign(new Error('The redaction stream has been flushed'), { code: 'ERR_REDACTION_STREAM_CLOSED' });
      return open.push(delta);
    },
    flush() {
      if (open === undefined) return '';
      const current = open;
      open = undefined;
      return current.flush();
    },
  };
}

function createBufferedRedactor(options: SecretRedactionOptions, limit: number): StreamingRedactor {
  let held = '';
  let suppressing = false;
  return {
    push(delta) {
      if (suppressing) return '';
      // Check the limit before copying any part of a large delta.
      if (delta.length >= limit - held.length) {
        held = '';
        suppressing = true;
        return '[REDACTED:credential]';
      }
      held += delta;
      return '';
    },
    flush() {
      const input = held;
      held = '';
      return redactSecrets({ input }, options);
    },
  };
}
