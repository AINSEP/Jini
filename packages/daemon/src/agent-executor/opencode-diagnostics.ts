import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { afterSettled } from '@jini-ai/core/errors/idioms';
import { redactSecrets } from '@jini-ai/core';
import type { RunLifecycle } from '../run-lifecycle.js';
import type { AgentCleanupFailureContext, TerminateChildTreeDeps } from './contracts.js';
import { reportPostCloseFailure, terminateChildTreeBestEffort } from './event-cleanup.js';

interface Diagnostics {
  env: NodeJS.ProcessEnv;
  read: RuntimeAgentDef['readQuietFailure'];
  line?: (value: string) => void;
  ordinary?: (value: string) => void;
}

const pipes = new WeakMap<ChildProcess, Diagnostics>();

// --print-logs binds even a sessionless stream error to the actual child.
// Split off private diagnostics before the recorder, journal and raw events.
export function captureOpenCode(child: ChildProcess, info: Diagnostics) {
  const source = child.stderr;
  if (!source) return;
  pipes.set(child, info);
  const ordinary = new PassThrough();
  child.stderr = ordinary;
  let pending = '';
  let overflow = false;
  const consume = (line: string) => {
    if (/^(?:timestamp=|(?:DEBUG|INFO|WARN|ERROR|TRACE)\s)/.test(line)) info.line?.(line);
    else {
      info.ordinary?.(line.trim());
      ordinary.write(line);
    }
  };
  source.setEncoding?.('utf8');
  source.on('data', (text: string) => {
    const lines = (pending + text).split('\n');
    pending = lines.pop()!;
    for (const line of lines) {
      if (!overflow) consume(line + '\n');
      overflow = false;
    }
    if (pending.length > 65536) { pending = ''; overflow = true; }
  });
  source.on('end', () => {
    if (pending && !overflow) consume(pending);
    ordinary.end();
  });
  source.on('error', error => ordinary.destroy(error));
}

interface Watch extends TerminateChildTreeDeps {
  child: ChildProcess;
  runId: string;
  lifecycle: RunLifecycle;
  onCleanupFailure: (context: AgentCleanupFailureContext) => void;
  resumeSessionId?: string | null | undefined;
}
type Signals = { capturedSessionId: string | undefined; cancelRequested: boolean; exhausted?: boolean; missing?: boolean; activity?: boolean };
const exhausted = /^(?:AI_APICallError:\s*)?Free usage limit reached\b/i;

function quotaFor(line: string, model: string | undefined, session?: string) {
  const [fields, reason] = line.split(' error.error="');
  if (!fields || !reason || !exhausted.test(reason)) return false;
  if (!/\bERROR\b/.test(fields) || !fields.includes(' message="stream error" ')) return false;
  const tokens = fields.split(' ');
  const owner = tokens.find(field => field.startsWith('session.id='));
  if (owner && session && owner !== 'session.id=' + session) return false;
  const [provider, ...id] = model?.split('/') ?? [];
  return tokens.includes('small=false') && tokens.includes('providerID=' + provider) && tokens.includes('modelID=' + id.join('/'));
}

function failQuota(ctx: Watch, signals: Signals, model: string) {
  const { child, lifecycle, runId, onCleanupFailure } = ctx;
  signals.exhausted = true;
  const message = 'Free usage limit reached for ' + model + '. Pick another model, add a key, or wait for the allowance to reset.';
  void afterSettled({ promise: lifecycle.emit({ runId, input: { event: 'error',
    data: { message, error: { code: 'RATE_LIMITED', message, retryable: false } } } }) });
  void terminateChildTreeBestEffort({ deps: ctx, child, runId, phase: 'failure-classification', onCleanupFailure });
  if (!child.killed) child.kill();
}

export function watchOpenCode(ctx: Watch, signals: Signals, model: string | undefined, fallback?: Diagnostics | 'acp') {
  const { child, lifecycle, runId } = ctx;
  const acp = fallback === 'acp';
  const info = pipes.get(child) ?? (acp ? undefined : fallback);
  if (!info) return () => {};
  let since = Date.now();
  let quotaAt: number | undefined;
  const progress = () => { since = Date.now() + 1; quotaAt = undefined; };
  // ACP produces handshake frames before it accepts a prompt. Its request
  // tracker alone can confirm a local refusal. CLI stdout has no such proof.
  const output = () => { if (!acp) signals.activity = true; progress(); };
  child.stdout?.on('data', output);
  info.ordinary = line => {
    if (!acp && model && /^(?:error: )?model not found: (\S+)$/i.exec(line)?.[1] === model) signals.missing = true;
  };
  child.stderr?.on('data', progress);
  info.line = line => {
    if (/message=(?:"?stream\b|"llm runtime selected"|"?tool)|service=llm\b/.test(line)) signals.activity = true;
    if (quotaFor(line, model, signals.capturedSessionId ?? ctx.resumeSessionId ?? undefined)) quotaAt ??= Date.now();
  };
  const stop = () => {
    clearInterval(timer);
    delete info.line;
    delete info.ordinary;
    child.stdout?.off('data', output);
    child.stderr?.off('data', progress);
  };
  // A provider may never close stdout. Report the classified reason once without killing a child
  // that might still recover. Activity after the log entry makes that entry stale for this watcher.
  const timer = setInterval(() => {
    if (signals.cancelRequested) return stop();
    const before = Date.now() - 6000;
    const sessionId = signals.capturedSessionId ?? ctx.resumeSessionId;
    try {
      const reason = quotaAt !== undefined && quotaAt <= before ? 'Free usage limit reached'
        : sessionId && before >= since ? info.read?.({ env: info.env, sessionId, since, before })?.message : undefined;
      if (!reason) return;
      stop();
      if (model && exhausted.test(reason)) return failQuota(ctx, signals, model);
      const message = redactSecrets({ input: reason.slice(0, 1200) });
      // A status, not an error: an error frame would close the chat on a run that can still recover.
      void afterSettled({ promise: lifecycle.emit({ runId, input: { event: 'agent',
        data: { type: 'status', label: message } } }) });
    } catch (error) {
      // A diagnostic reader must never take down the executor.
      stop();
      reportPostCloseFailure({ onCleanupFailure: ctx.onCleanupFailure, context: { runId, phase: 'failure-classification', pid: child.pid, error } });
    }
  }, 2000);
  timer.unref();
  return stop;
}
