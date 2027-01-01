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
export function captureDiagnostics(child: ChildProcess, info: Diagnostics) {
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

type Exhaustion = 'free' | 'credits';
function exhaustion(reason: string): Exhaustion | undefined {
  if (/^(?:AI_APICallError:\s*)?Free usage limit reached\b/i.test(reason)) return 'free';
  // A 429 alone can clear on retry. Only explicit billing evidence ends the turn.
  if (/\b(?:credit_balance_exhausted|insufficient_quota|no credits remaining|exceeded your current quota|credit balance is too low)\b/i.test(reason)) return 'credits';
  return undefined;
}

function matchesModel(tokens: string[], model: string | undefined) {
  const [provider, ...id] = model?.split('/') ?? [];
  return tokens.includes('small=false') && tokens.includes('providerID=' + provider) && tokens.includes('modelID=' + id.join('/'));
}

function quotaFor(line: string, model: string | undefined, session?: string) {
  const [fields, reason] = line.split(' error.error="');
  if (!fields || !reason) return undefined;
  if (!/\bERROR\b/.test(fields) || !fields.includes(' message="stream error" ')) return undefined;
  const tokens = fields.split(' ');
  const owner = tokens.find(field => field.startsWith('session.id='));
  if (owner && session && owner !== 'session.id=' + session) return undefined;
  return matchesModel(tokens, model) ? exhaustion(reason) : undefined;
}

function failQuota(ctx: Watch, signals: Signals, model: string, kind: Exhaustion) {
  const { child, lifecycle, runId, onCleanupFailure } = ctx;
  signals.exhausted = true;
  const message = kind === 'credits'
    ? 'The account for ' + model.split('/')[0] + ' has no credits left. Add credits or choose another model or key.'
    : 'Free usage limit reached for ' + model + '. Pick another model, add a key, or wait for the allowance to reset.';
  void afterSettled({ promise: lifecycle.emit({ runId, input: { event: 'error',
    data: { message, error: { code: 'RATE_LIMITED', message, retryable: false } } } }) });
  void terminateChildTreeBestEffort({ deps: ctx, child, runId, phase: 'failure-classification', onCleanupFailure });
  if (!child.killed) child.kill();
}

export function watchDiagnostics(ctx: Watch, signals: Signals, model: string | undefined, fallback?: Diagnostics | 'acp') {
  const { child, lifecycle, runId } = ctx;
  const acp = fallback === 'acp';
  const info = pipes.get(child) ?? (acp ? undefined : fallback);
  if (!info) return () => {};
  let since = Date.now();
  let quota: { at: number; kind: Exhaustion } | undefined;
  const progress = () => { since = Date.now() + 1; quota = undefined; };
  // ACP produces handshake frames before it accepts a prompt. Its request
  // tracker alone can confirm a local refusal. CLI stdout has no such proof.
  const output = () => { if (!acp) { signals.activity = true; } progress(); };
  child.stdout?.on('data', output);
  info.ordinary = line => {
    if (!acp && model && /^(?:error: )?model not found: (\S+)$/i.exec(line)?.[1] === model) signals.missing = true;
  };
  child.stderr?.on('data', progress);
  info.line = line => {
    if (/message=(?:"?stream\b|"llm runtime selected"|"?tool)|service=llm\b/.test(line)) signals.activity = true;
    const kind = quotaFor(line, model, signals.capturedSessionId ?? ctx.resumeSessionId ?? undefined);
    if (kind) quota ??= { at: Date.now(), kind };
  };
  const stop = () => {
    clearInterval(timer);
    delete info.line;
    delete info.ordinary;
    child.stdout?.off('data', output);
    child.stderr?.off('data', progress);
  };
  const quietReason = (before: number) => {
    const sessionId = signals.capturedSessionId ?? ctx.resumeSessionId;
    if (!sessionId || before < since) return undefined;
    return info.read?.({ env: info.env, sessionId, since, before })?.message;
  };
  // A provider may never close stdout. Report the classified reason once without killing a child
  // that might still recover. Activity after the log entry makes that entry stale for this watcher.
  const timer = setInterval(() => {
    if (signals.cancelRequested) { stop(); return; }
    const before = Date.now() - 6000;
    try {
      // A process-local failure takes precedence over the shared session log.
      const reason = quota ? undefined : quietReason(before);
      const kind = quota && quota.at <= before ? quota.kind : exhaustion(reason ?? '');
      if (model && kind) {
        stop();
        failQuota(ctx, signals, model, kind);
        return;
      }
      if (!reason) return;
      stop();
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
