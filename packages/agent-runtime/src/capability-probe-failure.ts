/**
 * What a failed `--help` capability probe leaves behind. A probe can fail for passing reasons (a slow
 * first start, a busy machine), so a failure is never evidence about the CLI's flags: they stay
 * unknown, the next run probes again, and the failure is reported to the host.
 */
import type { RuntimeCapabilityMap } from '@jini-ai/core/contracts/agents';
import { redactDiagnosticDetail } from '@jini-ai/core/redaction';
import { isCredentialEnvName } from './provider-env.js';

/** One failed probe, safe to log. */
export interface CapabilityProbeFailure {
  agentId: string;
  reason: 'timeout' | 'exit' | 'spawn-error';
  /** Present when the CLI exited by itself with a status code. */
  exitCode?: number;
  /** First line of the CLI's stderr, or the signal or error code; redacted and at most 500 characters. */
  detail: string;
  /** Always 0: the next run probes again. */
  retryAfterMs: number;
}

export type CapabilityProbeFailureReporter = (failure: CapabilityProbeFailure) => void;

/** How long one `--help` probe may take. A first start on a busy machine can be slow. */
export const CAPABILITY_PROBE_TIMEOUT_MS = 15_000;

/** The last failure of a probe that has not succeeded since. */
export type CapabilityProbeRetry = Pick<CapabilityProbeFailure, 'reason' | 'exitCode' | 'detail'>;

/** The parts of Node's `execFile` error that say why the probe failed. */
interface ProbeError {
  name?: string;
  message?: string;
  code?: string | number | null;
  killed?: boolean;
  signal?: string | null;
  stderr?: unknown;
}

/** A caller aborting the probe says nothing about the CLI. */
export function isProbeCancelled({ error }: { error: unknown }): boolean {
  return (error as ProbeError | null | undefined)?.name === 'AbortError';
}

function failureKind({ code, killed, signal }: ProbeError): Pick<CapabilityProbeFailure, 'reason' | 'exitCode'> {
  // `execFile` sets `killed` when its own time limit stopped the child.
  if (killed) return { reason: 'timeout' };
  if (typeof code === 'number') return { reason: 'exit', exitCode: code };
  return { reason: signal ? 'exit' : 'spawn-error' };
}

function failureText({ stderr, signal, code, message }: ProbeError): string {
  const output = typeof stderr === 'string' ? stderr.trim() : '';
  if (output) return output;
  if (signal) return `signal ${signal}`;
  if (code !== undefined && code !== null) return `code ${code}`;
  return message ?? 'unknown error';
}

/** Classify and redact a probe error. Credential values from the probe's own env are removed too. */
export function describeProbeError(
  { error, env }: { error: unknown; env: NodeJS.ProcessEnv },
): Pick<CapabilityProbeFailure, 'reason' | 'exitCode' | 'detail'> {
  const probeError = typeof error === 'object' && error !== null ? (error as ProbeError) : { message: String(error) };
  const environmentValues = Object.entries(env).flatMap(([name, value]) => (isCredentialEnvName({ name }) ? [value] : []));
  return {
    ...failureKind(probeError),
    detail: redactDiagnosticDetail({ input: failureText(probeError) }, { environmentValues }),
  };
}
