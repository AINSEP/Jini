import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
type ProcessRecorder = Partial<Pick<ObservabilityPort, 'recordFinished' | 'activeTraceparent' | 'reportError'>>;
import { readTrackerValue } from '@jini-ai/core/errors/idioms';
import { startProcessTrace } from '@jini-ai/platform/process';
import { isNonArrayRecord as isRecord } from '@jini-ai/core/records';
import type { ChildProcess } from 'node:child_process';
import { createInterface, type Interface } from 'node:readline';
import { dropBrokenStart, redactSecrets } from '@jini-ai/core/redaction';
import type { ProcessSpawnPort } from '../ports/process.js';
import { buildAgentEnv } from './agent-env.js';
import { errorMessageOf } from '@jini-ai/core/primitives';

export interface McpBridgeProbeResult {
  readonly ok: boolean;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly stderrTail: string;
  readonly elapsedMs: number;
}

/** The probe as the executor calls it: the host's `spawn` and env are already bound. */
export type McpBridgeProbe = (required: { readonly entry: McpBridgeProbeEntry }) => Promise<McpBridgeProbeResult>;

/** The bridge command to initialize: its argv and the env entries it adds to the baseline. */
export interface McpBridgeProbeEntry {
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
}

const STDERR_TAIL_BYTES = 2000;
/** Larger than the output, so a secret the output cut goes through is still whole when it is masked. */
const STDERR_BUFFER_BYTES = 16_384;

/** The last STDERR_TAIL_BYTES bytes of `text`, without the word the cut broke. */
function outputTail(text: string): string {
  const bytes = Buffer.from(text);
  if (bytes.length <= STDERR_TAIL_BYTES) return text;
  const from = bytes.length - STDERR_TAIL_BYTES;
  const tail = bytes.subarray(from).toString('utf8');
  return /\s/.test(String.fromCharCode(bytes[from - 1]!)) ? tail.trimStart() : dropBrokenStart({ text: tail });
}

/** Bounded stderr tail: keeps only the last STDERR_TAIL_BYTES bytes, redacted when read. The rolling
 * buffer is larger, so masking sees whole words before the cut. */
export function createStderrTail(maskText: (required: { readonly text: string }) => string): { append: (chunk: Buffer | string) => void; text: () => string } {
  let stderr = Buffer.alloc(0);
  let dropped = false;
  return {
    append: (chunk) => {
      const joined = Buffer.concat([stderr, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
      dropped ||= joined.length > STDERR_BUFFER_BYTES;
      stderr = joined.subarray(-STDERR_BUFFER_BYTES);
    },
    text: () => {
      const raw = stderr.toString('utf8');
      const masked = maskText({ text: dropped ? dropBrokenStart({ text: raw }) : raw });
      const redacted = redactSecrets({ input: masked }, {
        extraPatterns: [{ name: 'daemon_token', regex: /JINI_DAEMON_TOKEN\s*=\s*\S+/gi }],
      }).trim();
      return outputTail(redacted);
    },
  };
}

/** Resolve on the first stdout line that is the initialize (id 1) result. */
function watchInitializeReply(lines: Interface, onReply: () => void): void {
  lines.on('line', (line) => {
    try {
      const reply: { value: unknown } = { value: JSON.parse(line) };
      if (isRecord(reply) && reply.value.id === 1 && Object.hasOwn(reply.value, 'result')) onReply();
    } catch {
      // Startup chatter is not an initialize response; keep waiting for the matching reply.
    }
  });
}

/** Always reap the probe child; cleanup failures never replace the probe's own diagnostic. */
function reapProbe({ timer, lines, child }: {
  readonly timer: ReturnType<typeof setTimeout> | undefined; readonly lines: Interface | undefined; readonly child: ChildProcess | undefined;
}): void {
  clearTimeout(timer);
  lines?.close();
  try {
    child?.kill('SIGKILL');
  } catch {
    // A process already gone or refusing cleanup must not discard the original probe diagnostic.
  }
}

function traceBridge(port: ProcessRecorder | undefined, env: Record<string, string>,
  maskText: Parameters<typeof createStderrTail>[0]) {
  const trace = startProcessTrace({ port, label: 'mcp' });
  if (trace?.traceparent) env.TRACEPARENT = trace.traceparent;
  let stoppedBy: 'self' | 'timeout' | 'host' = 'self';
  let exited = false;
  let started = false;
  return {
    watch(child: ChildProcess) {
      if (!trace) return;
      started = !!child.pid;
      child.once('spawn', () => { started = true; });
      child.once('exit', () => { exited = true; });
      const tail = createStderrTail(maskText);
      child.stderr?.on('data', tail.append);
      child.once('close', (code, signal) => {
        /* Omit unavailable diagnostics. */
        const stderr = readTrackerValue({ read: () => tail.text() }) ?? '';
        trace.finish({ started, code, signal, stoppedBy, stderr });
      });
    },
    timeout() { stoppedBy = 'timeout'; },
    cleanup(child: ChildProcess | undefined) {
      if (!child) trace?.finish({ started: false, code: null, signal: null, stoppedBy });
      if (child && !exited && stoppedBy === 'self' && started) stoppedBy = 'host';
    },
  };
}

/** Initialize a disposable bridge without a run credential; always reap it after the bounded probe.
 * Spawn/errors/exits/timeouts return diagnostics rather than rejecting. Stderr is redacted, then cut to
 * its last 2000 bytes. `maskText` runs first, to mask the host's own values; what it removes stays removed.
 * @complexity O(n) in received bytes; stderr storage is bounded independently of child output.
 */
export async function probeMcpBridge(
  { entry, spawn, hostEnv }: { readonly entry: McpBridgeProbeEntry; readonly spawn: ProcessSpawnPort; readonly hostEnv: Readonly<Record<string, string | undefined>> },
  { processRecorder, baseEnv = buildAgentEnv({ hostEnv }), timeoutMs = 15_000, now = Date.now, maskText = ({ text }) => text }: {
    readonly processRecorder?: ProcessRecorder | undefined;
    readonly maskText?: (required: { readonly text: string }) => string;
    readonly baseEnv?: Readonly<Record<string, string>>;
    readonly timeoutMs?: number;
    readonly now?: () => number;
  } = {},
): Promise<McpBridgeProbeResult> {
  const startedAt = now();
  const env: Record<string, string> = { ...baseEnv, ...entry.env, JINI_RUN_ID: 'bridge-probe' };
  // Initialize needs no callback: never delegate a real run's authority to this diagnostic child.
  delete env.JINI_DAEMON_TOKEN;
  let child: ChildProcess | undefined;
  let lines: Interface | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stderr = createStderrTail(maskText);
  const result = (ok: boolean, exitCode: number | null = null, signal: string | null = null): McpBridgeProbeResult => ({
    ok, exitCode, signal, stderrTail: stderr.text(), elapsedMs: now() - startedAt,
  });
  const trace = traceBridge(processRecorder, env, maskText);
  let outcome: McpBridgeProbeResult;
  try {
    child = spawn({ command: entry.command, args: entry.args }, { env, stdio: 'pipe' });
    trace.watch(child);
    const bridge = child;
    lines = bridge.stdout ? createInterface({ input: bridge.stdout, crlfDelay: Infinity }) : undefined;
    const reader = lines;
    outcome = await new Promise<McpBridgeProbeResult>((resolve) => {
      const fail = (error: unknown): void => {
        stderr.append(`\n${errorMessageOf({ error: error })}`);
        resolve(result(false));
      };
      timer = setTimeout(() => { trace.timeout(); resolve(result(false)); }, timeoutMs);
      bridge.once('error', fail);
      bridge.once('exit', (code, signal) => resolve(result(false, code, signal)));
      bridge.once('close', (code, signal) => resolve(result(false, code, signal)));
      bridge.stderr?.on('data', stderr.append);
      bridge.stdin?.once('error', fail);
      reader?.once('error', fail);
      if (reader) watchInitializeReply(reader, () => resolve(result(true)));
      bridge.stdin?.end(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
        protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'jini-bridge-probe', version: '0' },
      } })}\n`);
    });
  } catch (error) {
    stderr.append(`\n${errorMessageOf({ error: error })}`);
    outcome = result(false);
  } finally {
    trace.cleanup(child);
    reapProbe({ timer, lines, child });
  }
  return outcome;
}
