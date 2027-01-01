/** @file Tool input errors shared by registration and normalization. */
import { redactSecrets } from './redact.js';

/**
 * Thrown by a `ToolHandler` (or a validator it calls, e.g. the kernel's `registration-kit.ts`
 * `requireString`/`requireInputRecord`/etc.) to mean "the caller's input was malformed or missing a
 * required field" — a fact about the CALL, not the server. `@jini-ai/daemon`'s `ToolExecutor.execute`
 * tags a handler rejection's `ToolExecutionResult.errorKind` as `'validation'` when the thrown error
 * is `instanceof ToolInputError`, and every HTTP-facing mapping of a `'failed'` execution (today:
 * `@jini-ai/http-kit`'s `delegated-tools.ts`) uses that tag to answer with a 4xx instead of folding
 * it into the same redacted 500 an actual internal/infrastructure failure gets.
 *
 * The message itself is already caller-actionable (`withSchemaOnRejection` appends the tool's own
 * input schema to it), so nothing beyond "this IS one of these" needs to survive the `instanceof`
 * check. The one extra field: a tool may separately vouch for record identifiers it obtained from its
 * own records. Free-text preparation stays at the transport; it must never recover identifiers from
 * the message.
 */
export class ToolInputError extends Error {
  /** Only before any card, write or other external effect. Omit when the outcome is uncertain. */
  declare readonly dispatch?: 'not-dispatched';
  declare readonly recordIds?: readonly string[];

  constructor({ message, recordIds, dispatch }: { message: string; dispatch?: 'not-dispatched'; recordIds?: readonly string[] }, optional: ErrorOptions = {}) {
    super(message, optional);
    this.name = 'ToolInputError';
    if (dispatch === 'not-dispatched') this.dispatch = dispatch;
    const validated = ToolInputError.validateRecordIds(recordIds);
    if (validated) Object.defineProperty(this, 'recordIds', { value: validated });
  }

  /** Check again at transport boundaries, including when receiving a typed peer frame. */
  static validateRecordIds(value: unknown, options: { exactSecrets?: readonly string[] } = {}): readonly string[] | undefined {
    if (!Array.isArray(value) || value.length > 5) return undefined;
    const ids = value.filter((id): id is string => typeof id === 'string'
      && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id)
      && redactSecrets({ input: id }, options) === id);
    return ids.length ? Object.freeze([...new Set(ids)]) : undefined;
  }
}

/** Keeps caller shape failures distinct from infrastructure/policy failures in the gate. */
export class ToolInputNormalizationError extends ToolInputError {}
