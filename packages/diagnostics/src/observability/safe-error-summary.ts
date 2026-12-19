import { redactSecrets } from "@jini-ai/core/redaction";
import type { ErrorRedactionOptions } from "./redacted-error.js";

export interface SafeErrorSummaryOptions extends ErrorRedactionOptions {
  /** Maximum UTF-16 code units. Defaults to 1024. Invalid limits use the default. */
  maxLength?: number;
}

export interface SafeErrorSummary {
  code: string;
  message: string;
  truncated: boolean;
}

const DEFAULT_MAX_LENGTH = 1024;
const MAX_VALUES = 32;
const SAFE_CODE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

function isObject(value: unknown): value is object {
  return (typeof value === "object" && value !== null) || typeof value === "function";
}

function ownData(value: unknown, key: string): unknown {
  if (!isObject(value)) return undefined;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    // Accessors can execute caller code. Only read the value of a data descriptor.
    return descriptor && Object.hasOwn(descriptor, "value") ? descriptor.value : undefined;
  } catch {
    // A proxy may reject inspection of an individual field.
    return undefined;
  }
}

function errorKind(value: unknown): "AGGREGATE_ERROR" | "ERROR" | undefined {
  try {
    if (value instanceof AggregateError) return "AGGREGATE_ERROR";
    if (value instanceof Error) return "ERROR";
  } catch {
    // A revoked proxy or a throwing prototype trap still gets an object summary.
    return undefined;
  }
}

function fallbackCode(value: unknown): string {
  if (value === null) return "THROWN_NULL";
  return errorKind(value) ?? `THROWN_${typeof value}`.toUpperCase();
}

function messageFor(value: unknown): string {
  if (!isObject(value)) return String(value);
  const message = ownData(value, "message");
  if (typeof message === "string") return message;
  // Arbitrary object fields can contain unlabeled secrets or run custom serialization.
  return errorKind(value) ? "Error" : `Non-Error thrown: ${typeof value}`;
}

interface SummaryParts {
  messages: string[];
  ancestors: Set<unknown>;
  limited: boolean;
}

function appendAggregate(parts: SummaryParts, errors: unknown): void {
  if (!Array.isArray(errors)) return;
  const length = ownData(errors, "length");
  if (typeof length !== "number") return;
  for (let index = 0; index < length; index += 1) {
    // Cap visits across the entire tree, including sparse arrays and shared errors.
    if (parts.messages.length === MAX_VALUES) {
      parts.limited = true;
      break;
    }
    appendValue(parts, ownData(errors, String(index)), "Aggregate member: ");
  }
}

function appendValue(parts: SummaryParts, value: unknown, prefix: string): void {
  // Traverse a fixed number of values so a long chain cannot exhaust the call stack.
  if (parts.messages.length === MAX_VALUES) {
    parts.limited = true;
    return;
  }
  if (parts.ancestors.has(value)) {
    parts.messages.push(prefix + "[Circular error]");
    return;
  }
  parts.messages.push(prefix + messageFor(value));
  const kind = errorKind(value);
  if (!kind) return;

  parts.ancestors.add(value);
  const cause = ownData(value, "cause");
  // Undefined also represents an absent or inaccessible cause.
  if (cause !== undefined) appendValue(parts, cause, "Caused by: ");
  if (kind === "AGGREGATE_ERROR") appendAggregate(parts, ownData(value, "errors"));
  parts.ancestors.delete(value);
}

function safeCode(value: unknown, redact: (text: string) => string): string {
  const code = ownData(value, "code");
  // Identifier syntax alone can admit credential tokens. Drop a code the redactor changes.
  if (typeof code === "string" && SAFE_CODE.test(code) && redact(code) === code) return code;
  return fallbackCode(value);
}

/**
 * Project a thrown value into a redacted report message. Reads own data fields, includes
 * Error causes and aggregate members, and omits stacks and unrelated object fields.
 * @complexity O(n) traversal text plus the cost of core redaction, with at most 32 values.
 */
export function safeErrorSummary(
  required: { error: unknown },
  options: SafeErrorSummaryOptions = {},
): SafeErrorSummary {
  let error: unknown;
  try {
    error = required.error;
    const { maxLength = DEFAULT_MAX_LENGTH, exactSecrets, extraPatterns } = options;
    const limit = Number.isSafeInteger(maxLength) && maxLength >= 0 ? maxLength : DEFAULT_MAX_LENGTH;
    const redact = (input: string): string =>
      redactSecrets({ input }, { ...(exactSecrets && { exactSecrets }), ...(extraPatterns && { extraPatterns }) });
    const parts: SummaryParts = { messages: [], ancestors: new Set(), limited: false };
    appendValue(parts, error, "");
    // Redact complete messages before applying the output limit so no secret is cut mid-match.
    const message = redact(parts.messages.join("\n"));
    return {
      code: safeCode(error, redact),
      message: message.slice(0, limit),
      truncated: parts.limited || message.length > limit,
    };
  } catch {
    // If inspection or redaction fails, no unredacted text can reach the report.
    return { code: fallbackCode(error), message: "", truncated: true };
  }
}
