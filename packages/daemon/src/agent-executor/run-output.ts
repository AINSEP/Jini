import { afterSettled } from '@jini-ai/core/errors/idioms';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { redactSecrets } from '@jini-ai/core';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import type { RunErrorPayload, RunProtocolEvent } from '@jini-ai/protocol';
import type { TerminalRunOutcome } from '../close-status.js';
import type { RunLifecycle } from '../run-lifecycle.js';

/** What the observer has seen of a run so far; `diagnostic` is the last terminal-prefixed failure line. */
interface OutputSeen { text: boolean; tool: boolean; error: boolean; noReply: boolean; diagnostic: string | undefined }

// Only a terminal-prefixed failure overrides real output; ordinary assistant explanations
// can mention empty output or headless permissions without being failed runs themselves.
// One pattern per diagnostic; a line is a diagnostic when any of them matches.
const EMPTY_OUTPUT = /^(?:jetski|agy|error|fatal):\s*no (?:output|response) produced(?:\s*[—–:-]|[.!]\s*$)/i;
// Some terminal diagnostics spell out the denial after a generic no-output prefix.
// A CLI can report empty output and give the denial as its reason on the same line. Only the
// explicit verdict counts: "headless" or "permission" alone can be incidental.
const EXPLICIT_PERMISSION_DENIAL = /\b(?:permission denied|auto-denied)\b/i;
const DIAGNOSTIC_LINES: readonly RegExp[] = [
  EMPTY_OUTPUT,
  /^(?:jetski|agy|error|fatal):\s*(?:error:\s*)?permission denied\b.*headless/i,
  /^(?:jetski|agy|error|fatal):\s*headless\b.*auto-denied/i,
];

/** Records whether the event is assistant text, tool activity or a run error. */
function noteActivity(seen: OutputSeen, event: RunProtocolEvent): void {
  if (event.kind === 'error') {
    seen.error = true;
    if (event.payload.error?.code === 'NO_REPLY') seen.noReply = true;
  }
  if (event.kind !== 'agent') return;
  const payload = event.payload;
  if (payload.type === 'text_delta' && payload.delta.trim()) seen.text = true;
  if (payload.type === 'tool_use' || payload.type === 'tool_result') seen.tool = true;
}

/**
 * Appends a watched output chunk to its 8 KiB tail and keeps the latest failure line found there.
 * stderr is always watched; stdout only for plain-stdout agents, whose stdout is the CLI's own text.
 */
function noteDiagnostic(
  { seen, tails, event, plainStdout }: { seen: OutputSeen; tails: { stdout: string; stderr: string }; event: RunProtocolEvent; plainStdout: boolean },
): void {
  if (event.kind !== 'stderr' && !(plainStdout && event.kind === 'stdout')) return;
  const channel = event.kind === 'stderr' ? 'stderr' : 'stdout';
  tails[channel] = (tails[channel] + event.payload.chunk).slice(-8192);
  const line = tails[channel].split(/\r?\n/).findLast(value => DIAGNOSTIC_LINES.some(pattern => pattern.test(value.trim())));
  if (line) seen.diagnostic = line;
}

/**
 * True when the run's own outcome stands; false when the observed output turns it into a failure.
 * A capped run may have nothing to show: its turns were used up, which is not an empty reply.
 */
function keepsOutcome(status: TerminalRunOutcome, seen: OutputSeen, terminalReason: string | undefined): boolean {
  if (status === 'cancelled') return true;
  if (seen.diagnostic) return false;
  return status === 'failed' || (!seen.error && (seen.text || seen.tool || terminalReason === 'max_tool_turns'));
}

/** The structured reason and readable message for a run that produced no usable reply.
 * The readable reason recorded when an apparently finished run is turned into a failure.
 * The structured reason lets callers distinguish missing output from a permissions failure. */
function noReplyError(agentName: string, diagnostic: string | undefined): RunErrorPayload {
  const denied = diagnostic !== undefined
    && (!EMPTY_OUTPUT.test(diagnostic.trim()) || EXPLICIT_PERMISSION_DENIAL.test(diagnostic));
  const reason = denied ? 'permission_denied' : 'no_output';
  const cause = reason === 'permission_denied' ? 'permission denied in headless mode' : 'no output produced';
  const text = diagnostic
    ? `${agentName} failed: ${cause}. ${diagnostic}`
    : `${agentName} returned no assistant text or tool activity. Please retry.`;
  const message = redactSecrets({ input: text.slice(0, 1200) });
  // A diagnostic is a line of the process's own output, quoted into the reason.
  return { message, error: { code: 'NO_REPLY', message, details: { reason } }, ...(diagnostic ? { messageIsOutput: true as const } : {}) };
}

interface SettleOptions {
  /** The parser's ending for the run, when it named one (`max_tool_turns` for a turn cap). */
  terminalReason?: string | undefined;
  /** Looks up why a run failed when its stream did not say; see `RuntimeAgentDef.readRunFailure`. */
  explain?: (() => ReturnType<NonNullable<RuntimeAgentDef['readRunFailure']>>) | undefined;
}

/** The looked-up reason as a redacted error event. A run that already has one is not looked up; a failing lookup adds nothing. */
function explainedError({ agentName, seen, explain }: { agentName: string; seen: OutputSeen; explain: SettleOptions['explain'] }): RunErrorPayload | null {
  if (seen.error || seen.diagnostic) return null;
  try {
    const found = explain?.();
    if (!found) return null;
    const message = redactSecrets({ input: `${agentName} failed: ${found.message}`.slice(0, 1200) });
    return { message, error: { code: found.code, message } };
  } catch {
    return null;
  }
}

/** The error still to emit when a run closes as failed, or null when its reason is already known. */
function closingError({ agentName, seen, keeps, explain }: { agentName: string; seen: OutputSeen; keeps: boolean; explain: SettleOptions['explain'] }): RunErrorPayload | null {
  const found = explainedError({ agentName, seen, explain });
  if (found) return found;
  // The parser already emitted the redacted reason. A second error could mask it in clients.
  const alreadyReported = seen.noReply || (seen.error && !seen.diagnostic);
  if (keeps || alreadyReported) return null;
  return noReplyError(agentName, seen.diagnostic);
}

/**
 * Observe canonical run events, including delegated MCP tools, and reject empty successes.
 * Diagnostics are bounded to 8 KiB; raw progress and private thinking are not assistant output.
 * Returns a close-time guard that unsubscribes and emits a readable error before terminal failure.
 * @complexity O(received bytes), with bounded diagnostic storage.
 */
export function observeRunOutput(
  { lifecycle, runId, agentName }: { lifecycle: RunLifecycle; runId: string; agentName: string },
  { plainStdout = false }: { plainStdout?: boolean } = {},
): { release(): Promise<void>; settle(input: { status: TerminalRunOutcome }, options?: SettleOptions): Promise<TerminalRunOutcome> } {
  const seen: OutputSeen = { text: false, tool: false, error: false, noReply: false, diagnostic: undefined };
  const tails = { stdout: '', stderr: '' };
  const subscription = lifecycle.stream({ runId, onEvent: event => {
    noteActivity(seen, event);
    noteDiagnostic({ seen, tails, event, plainStdout });
  } }).catch(error => {
    // An observer failure is a daemon diagnostic, not evidence that the agent failed.
    createConsoleLogger({ prefix: '' }).warn({ message: `[@jini-ai/daemon] agent-executor: output observer unavailable for run "${runId}"` }, { error });
    return null;
  });

  // A watchdog can already have settled the run; its terminal state must still win.
  const report = (data: RunErrorPayload) => afterSettled({ promise: lifecycle.emit({ runId, input: { event: 'error', data } }) });

  return {
    async release() {
      const observer = await subscription;
      if (observer?.kind === 'ok') observer.unsubscribe();
    },
    async settle({ status }, { explain, terminalReason } = {}) {
      const observer = await subscription;
      // Without observation, missing events cannot prove an empty run; keep its real outcome.
      if (observer?.kind !== 'ok') return status;
      observer.unsubscribe();
      const keeps = keepsOutcome(status, seen, terminalReason);
      if (keeps && status !== 'failed') return status;
      const closing = closingError({ agentName, seen, keeps, explain });
      if (closing) await report(closing);
      return 'failed';
    },
  };
}
