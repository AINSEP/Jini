import type { ErrorDescriber } from '@jini-ai/core';
import { thrownOwnStack } from '@jini-ai/core/redaction';
import { errorType, redactLabel } from './otel.js';

export interface ReportedErrorDescription {
 type: string;
 message: string;
 stack?: string;
 /** Redacted end of a failed program's stderr, when the error carries one. */
 stderr?: string;
 exitCode?: number;
 signal?: string;
}

// Error trackers group by type + message and show the stack, so unlike span exports (type only) they
// need text. Both pass through the same secret-shape redaction request targets use, then are capped
// (redact first: a cut could leave a secret prefix too short to match):
// a handler error can embed a whole response body.
const MAX_MESSAGE = 1024;
const MAX_STACK_LINES = 30;
// The end of stderr names the failure. Redact all of it before cutting, for the same reason as above.
const MAX_STDERR = 2048;

/** Read structurally, so this stays independent of whichever process runner raised the error. */
function programOutcome({ error }: { error: unknown }): Pick<ReportedErrorDescription, 'stderr' | 'exitCode' | 'signal'> {
 if (!(error instanceof Error)) return {};
 const { stderr, exitCode, signal } = error as Error & { stderr?: unknown; exitCode?: unknown; signal?: unknown };
 return {
  ...(typeof stderr === 'string' && stderr ? { stderr: redactLabel({ text: stderr }).slice(-MAX_STDERR) } : {}),
  ...(typeof exitCode === 'number' ? { exitCode } : {}),
  ...(typeof signal === 'string' && /^SIG[A-Z0-9]{1,12}$/.test(signal) ? { signal } : {}),
 };
}

/** Vendor-neutral, redacted view of a reported error that any error-tracker adapter can send.
 * Secret shapes (tokens, keys, `password=…`) are blanked; e-mails and hostnames are NOT — callers
 * must not put personal data in error messages (see the plan's PII section).
 * This provider contract uses the same secret-only policy as exported telemetry labels and
 * retains grouping labels and stack frames. Use `safeErrorSummary` for the core redaction
 * policy, host-supplied secrets and a bounded message that includes causes.
 * @param required The raw error as handed to `ObservabilityPort.reportError`.
 * @returns Type label, redacted capped message, redacted capped stack when there is one, and a
 * program failure's redacted stderr tail, exit code and signal when the error carries them.
 * @complexity O(n) in message + stack length. */
export function describeReportedError({ error }: { error: unknown }, { describer }: { describer?: Pick<ErrorDescriber, 'describeErrorParts'> } = {}): ReportedErrorDescription {
 const type = errorType({ error }, describer ? { describer } : {});
 const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : type;
 const own = error instanceof Error ? thrownOwnStack({ error }) : null;
 const stack = own === null ? undefined : redactLabel({ text: own }).split('\n').slice(0, MAX_STACK_LINES).join('\n');
 return { type, message: redactLabel({ text: raw }).slice(0, MAX_MESSAGE), ...(stack ? { stack } : {}), ...programOutcome({ error }) };
}
