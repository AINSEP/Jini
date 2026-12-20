import { redactSecrets } from './redact.js';
import type { SecretRedactionOptions } from './redaction-patterns.js';

const DEFAULT_MAX_HOLD = 4096;

export interface StreamingRedactionOptions extends SecretRedactionOptions {
  /** Maximum unresolved input in UTF-16 code units. Defaults to 4096. */
  maxHold?: number;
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
}

/**
 * Applies the batch redaction policy to ordered text deltas. Use one instance per stream and
 * concatenate the returns from push and the final flush. A repeated flush returns an empty string.
 *
 * Context-sensitive policies can depend on the entire input, so their text remains unresolved
 * until EOF. Below maxHold the result equals redactSecrets on the original text. At maxHold the
 * stream emits one redaction marker, discards its buffer, and suppresses output through EOF
 * because a safe resumption point cannot be established for every supported pattern.
 */
export function createStreamingRedactor(options: StreamingRedactionOptions = {}): StreamingRedactor {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    invalidOption('options must be an object');
  }
  validatePolicy(options);
  const limit = holdLimit(options);
  return closeOnFlush(createBufferedRedactor(options, limit));
}

function closeOnFlush(redactor: StreamingRedactor): StreamingRedactor {
  let closed = false;
  return {
    push(delta) {
      // Finalizing the stream also finalizes all of its match boundaries.
      if (closed) throw Object.assign(new Error('The redaction stream has been flushed'), { code: 'ERR_REDACTION_STREAM_CLOSED' });
      return redactor.push(delta);
    },
    flush() {
      if (closed) return '';
      closed = true;
      return redactor.flush();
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
        return options.policy === 'exact-only' ? options.marker ?? '[REDACTED:exact_secret]' : '[REDACTED:credential]';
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
