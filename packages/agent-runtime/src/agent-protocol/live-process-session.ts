import type { ChildProcess } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { randomUUID } from 'node:crypto';
import { createOpenCodeDeleteHook } from '../defs/opencode/delete-hook.js';
import type { LiveBinding, RuntimeLiveSession, RuntimeLiveSessionPorts } from '@jini-ai/core/contracts/agents/live-chat-session';

const INTERRUPT_GRACE_MS = 5_000;

type Platform = { child: ChildProcess; stderr: Buffer; signal: NodeJS.Signals };
type Session = RuntimeLiveSession<Platform>;
type Ports = RuntimeLiveSessionPorts<Platform>;
type Turn = NonNullable<Awaited<ReturnType<Session['bind']>>>['turn'];
type Sink = Parameters<Turn['attach']>[0];
type Rpc = NonNullable<NonNullable<Awaited<ReturnType<Session['bind']>>>['turn']['rpc']>;

export function reuseRpcLaunch({ argv }: { argv: readonly string[] }) {
  return { args: [...argv], comparable: [...argv], setOwner() {} };
}

export function createPiLiveSession(ports: Ports): Session {
  return new LiveProcessSession(ports, 'pi-rpc');
}

export function createAcpLiveSession(ports: Ports): Session {
  return new LiveProcessSession(ports, 'acp-json-rpc');
}

type DeleteHook = ReturnType<typeof createOpenCodeDeleteHook>;

export function createOpenCodeAcpLiveSession(ports: Ports): Session {
  return new LiveProcessSession(ports, 'acp-json-rpc', () => createOpenCodeDeleteHook());
}

/** An ACP session for another CLI that takes a delete hook. */
export function createHookedAcpLiveSession(createHook: () => DeleteHook) {
  return (ports: Ports): Session => new LiveProcessSession(ports, 'acp-json-rpc', createHook);
}

export function createStdioLiveSession(ports: Ports): Session {
  return new LiveProcessSession(ports, 'stream-json');
}

class LiveProcessSession implements Session {
  private child!: ChildProcess;
  private runId = '';
  private requestId = 0;
  private readonly acpState: Rpc['acpState'] = {};
  private sessionId: string | null = null;
  private pending = true;
  private settling: Promise<void> | undefined;
  private closing: Promise<void> | undefined;
  private release: (() => void) | undefined;
  private cancelInterrupt: (() => void) | undefined;
  private cancelIdle: (() => void) | undefined;
  private unobserve: (() => void) | undefined;
  private scratch: string | undefined;
  private onExit: Parameters<Rpc['onExit']>[0] | undefined;
  private detachStream: (() => void) | undefined;
  private waiters: Array<() => void> = [];

  private deleteHook: DeleteHook | undefined;

  constructor(private readonly ports: Ports, private readonly format: Rpc['format'] | 'stream-json',
    private readonly createHook?: () => DeleteHook) {}

  async prepareEnvironment({ env, staged }: Parameters<NonNullable<Session['prepareEnvironment']>>[0]) {
    if (!this.createHook || !staged.nativeDeleteApproval) return;
    this.deleteHook = this.createHook();
    return this.deleteHook.prepare(env);
  }
  get chat() { return this.ports.chat; }
  active() { return this.pending || this.settling !== undefined; }
  idle() { return !this.closing && !this.active(); }

  whenIdle(): Promise<void> {
    // An exiting process remains busy until its current turn and cleanup settle.
    if (this.closing) return this.closing;
    if (this.idle()) return Promise.resolve();
    return new Promise(resolve => this.waiters.push(resolve));
  }

  private wake() {
    for (const resolve of this.waiters.splice(0)) resolve();
  }

  compatible({ input, launch }: Pick<LiveBinding, 'input' | 'launch'>) {
    return !this.closing && launch.config === this.ports.config && !input.newSessionId
      && (!input.resumeSessionId || this.sessionId === input.resumeSessionId);
  }

  private readonly closed = () => { void this.stop(true); };

  start({ child, runId, release }: Parameters<Session['start']>[0]) {
    this.child = child;
    this.runId = runId;
    this.release = release;
    this.unobserve = this.ports.observeChild({ child, runId });
    this.scratch = this.ports.adoptScratch({ runId });
    child.once('close', this.closed);
  }

  async bind(binding: LiveBinding) {
    const { input } = binding;
    // A process may close while the registry is awaiting spawn confirmation.
    if (this.closing) return undefined;
    this.cancelIdle?.();
    this.pending = true;
    this.runId = input.runId;
    this.ports.live.pool.touch(this);
    this.deleteHook?.begin(binding);
    const turn = this.format === 'stream-json' ? this.streamTurn() : this.rpcTurn(this.format, binding.staged);
    return { child: this.child, turn };
  }

  private rpcTurn(format: Rpc['format'], staged: LiveBinding['staged']): Turn {
    const { deleteHook } = this;
    // A reused child takes its approval requirement from the current owner turn.
    const checksDeleteHook = this.createHook !== undefined && staged.nativeDeleteApproval !== undefined;
    const requiresDeleteHook = checksDeleteHook && staged.allowDeleteWithoutApproval !== true;
    const rpc: Rpc = {
      ...(deleteHook || checksDeleteHook ? { onPromptReady: () => this.verifyDeleteHook(deleteHook) } : {}),
      ...(requiresDeleteHook ? { nativeDeleteReady: () => deleteHook?.isReady() === true } : {}),
      format,
      acpState: this.acpState,
      onExit: listener => { this.onExit = listener; },
      finish: (settle, sessionId) => this.finish(settle, sessionId),
      nextRequestId: () => ++this.requestId,
      cancel: interrupt => this.interrupt(interrupt),
    };
    return { rpc, ownerMessageId: randomUUID(), sessionId: undefined, attach() {}, complete() {}, peer() {},
      stop: () => this.stop() };
  }

  private verifyDeleteHook(hook: LiveProcessSession['deleteHook']) {
    if (!hook?.isReady()) {
      this.ports.warn({ message: 'The agent did not load its native delete approval hook. Check the agent CLI configuration before relying on delete approval.' });
    }
  }

  private interrupt(interrupt: () => void) {
    // Release the chat if the agent ignores cancellation. A prompt must never overlap the cancelled turn.
    if (this.cancelInterrupt || this.closing) return;
    this.deleteHook?.end();
    this.cancelInterrupt = this.ports.live.scheduler.schedule({
      delayMs: INTERRUPT_GRACE_MS, callback: () => { void this.stop(); },
    });
    try { interrupt(); }
    catch { void this.stop(); } // A failed write requires process termination.
  }

  private streamTurn(): Turn {
    return {
      promptInputFormat: 'stream-json',
      ownerMessageId: randomUUID(),
      sessionId: this.sessionId ?? undefined,
      attach: sink => this.attachStream(sink),
      complete() {},
      peer() {},
      stop: () => this.stop(),
    };
  }

  private attachStream(sink: Sink) {
    const { child } = this;
    const decoder = new StringDecoder('utf8');
    const scanner = this.ports.scanControl({ feed: line => this.streamFrame({ line, sink }) });
    const stdout = (chunk: Buffer) => scanner.scanControlLines(decoder.write(chunk));
    const stderr = (chunk: Buffer) => sink.stderr(chunk);
    child.stdout?.on('data', stdout);
    child.stderr?.on('data', stderr);
    this.detachStream = () => {
      child.stdout?.off('data', stdout);
      child.stderr?.off('data', stderr);
    };
    this.onExit = sink.finish;
  }

  private streamFrame({ line, sink }: { line: string; sink: Sink }) {
    // A result may be followed by control frames in the same chunk. Only the active turn consumes them.
    if (!this.detachStream) return;
    sink.stdout(line + '\n');
    let frame: Record<string, unknown>;
    try { frame = JSON.parse(line); }
    catch { return; } // The run parser already received the diagnostic line.
    if (frame && typeof frame.session_id === 'string') this.sessionId = frame.session_id;
    if (frame?.type === 'result') {
      this.detachStream();
      this.detachStream = undefined;
      this.finish(() => sink.finish(frame.is_error === true ? 1 : 0, null));
    }
  }

  private finish(settle: () => Promise<void>, sessionId?: string | null) {
    this.deleteHook?.end();
    this.cancelInterrupt?.();
    this.cancelInterrupt = undefined;
    if (sessionId !== undefined) this.sessionId = sessionId;
    this.onExit = undefined;
    this.settling = settle().finally(() => {
      this.ports.clearRun({ runId: this.runId });
      this.pending = false;
      this.settling = undefined;
      this.wake();
      if (!this.closing) this.cancelIdle = this.ports.live.scheduler.schedule({
        delayMs: this.ports.live.idleMs, callback: () => { void this.stop(); },
      });
    });
    void this.settling.catch(() => { void this.stop(); });
  }

  private async dispose(exited: boolean) {
    this.cancelIdle?.();
    this.cancelInterrupt?.();
    if (this.deleteHook) await this.deleteHook.close();
    const { child, runId } = this;
    // Shutdown can win while the registry is still reserving a slot.
    if (!child) return;
    child.off('close', this.closed);
    this.detachStream?.();
    try {
      // The daemon owns process-tree termination on delete and shutdown.
      if (!exited) await this.ports.terminateChild({ child, runId });
    } finally {
      await this.releaseTurnOnExit(child);
    }
  }

  private async releaseTurnOnExit(child: ChildProcess) {
    this.unobserve?.();
    try { await this.settleOnExit(child); }
    finally {
      this.ports.clearRun({ runId: this.runId });
      // The first run's scratch was adopted by this process and must outlive individual turns.
      if (this.scratch) await this.ports.cleanupScratch({ runId: this.scratch });
    }
  }

  private async settleOnExit(child: ChildProcess) {
    await this.onExit?.(child.exitCode || 1, child.signalCode);
    await this.settling?.catch(() => {});
  }

  stop(exited = false): Promise<void> {
    this.closing ??= Promise.resolve().then(() => this.dispose(exited)).finally(() => {
      this.ports.forget({ crashed: exited });
      this.release?.();
      this.wake();
    });
    return this.closing;
  }
}
