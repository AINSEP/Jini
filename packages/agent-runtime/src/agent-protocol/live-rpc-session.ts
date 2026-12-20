import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { LiveBinding, RuntimeLiveSession, RuntimeLiveSessionPorts } from '@jini-ai/core/contracts/agents/live-chat-session';

type Platform = { child: ChildProcess; stderr: Buffer; signal: NodeJS.Signals };
type Session = RuntimeLiveSession<Platform>;
type Ports = RuntimeLiveSessionPorts<Platform>;
type Rpc = NonNullable<NonNullable<Awaited<ReturnType<Session['bind']>>>['turn']['rpc']>;

export function reuseRpcLaunch({ argv }: { argv: readonly string[] }) {
  return { args: [...argv], comparable: [...argv], setOwner() {} };
}

export function createRpcLiveSession(ports: Ports): Session {
  return new RpcLiveSession(ports);
}

class RpcLiveSession implements Session {
  private child!: ChildProcess;
  private runId = '';
  private requestId = 0;
  private sessionId: string | null = null;
  private pending = true;
  private settling: Promise<void> | undefined;
  private closing: Promise<void> | undefined;
  private release: (() => void) | undefined;
  private cancelIdle: (() => void) | undefined;
  private unobserve: (() => void) | undefined;
  private scratch: string | undefined;
  private onExit: Parameters<Rpc['onExit']>[0] | undefined;
  private waiters: Array<() => void> = [];

  constructor(private readonly ports: Ports) {}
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

  async bind({ input }: LiveBinding) {
    // A process may close while the registry is awaiting spawn confirmation.
    if (this.closing) return undefined;
    this.cancelIdle?.();
    this.pending = true;
    this.runId = input.runId;
    this.ports.live.pool.touch(this);
    const rpc: Rpc = {
      onExit: listener => { this.onExit = listener; },
      finish: (settle, sessionId) => this.finish(settle, sessionId),
      nextRequestId: () => ++this.requestId,
    };
    return { child: this.child, turn: {
      rpc, ownerMessageId: randomUUID(), sessionId: undefined, attach() {}, complete() {}, peer() {},
      stop: () => this.stop(),
    } };
  }

  private finish(settle: () => Promise<void>, sessionId?: string | null) {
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
    const { child, runId } = this;
    child.off('close', this.closed);
    this.unobserve?.();
    // The daemon owns process-tree termination on delete and shutdown.
    if (!exited) await this.ports.terminateChild({ child, runId });
    await this.onExit?.(child.exitCode ?? 1, child.signalCode);
    await this.settling?.catch(() => {});
    this.ports.clearRun({ runId });
    if (this.scratch) await this.ports.cleanupScratch({ runId: this.scratch });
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
