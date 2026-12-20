import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { Frame, LiveBinding, LiveTurnSink, RuntimeLiveSession, RuntimeLiveSessionPorts } from '@jini-ai/core/contracts/agents/live-chat-session';
import { codexLiveFrames } from './live-stream.js';

type Platform = { child: ChildProcess; stderr: Buffer; signal: NodeJS.Signals };
type Ports = RuntimeLiveSessionPorts<Platform>;

export function createCodexLiveSession(ports: Ports): RuntimeLiveSession<Platform> {
  return new CodexLiveSession(ports);
}

class CodexLiveSession implements RuntimeLiveSession<Platform> {
  private child!: ChildProcess;
  private threadId?: string;
  private turnId?: string;
  private runId = '';
  private release?: () => void;
  private releaseIo?: () => void;
  private idleTimer?: () => void;
  private closing?: Promise<void>;
  private finishing?: Promise<void>;
  private sink: LiveTurnSink<Platform> | undefined;
  private owner = false;
  private usage: Frame = {};
  private cancelPending = false;
  private bound = true;
  private id = 0;
  private waiters: (() => void)[] = [];
  private pending = new Map<number, (frame: Frame) => void>();
  private home?: { path: string; cleanup(): Promise<void> };
  private closeTools: (() => Promise<void>) | undefined;
  private readonly decoder = new StringDecoder('utf8');
  private readonly scanner;

  constructor(private readonly ports: Ports) {
    this.scanner = ports.scanControl({ feed: line => this.receive(JSON.parse(line) as Frame) });
  }

  get chat() { return this.ports.chat; }
  active() { return this.bound; }
  idle() { return !this.bound && !this.closing; }
  whenIdle() {
    return this.bound ? new Promise<void>(resolve => this.waiters.push(resolve)) : Promise.resolve();
  }

  compatible({ input, launch }: Pick<LiveBinding, 'input' | 'launch'>) {
    return !this.closing && launch.config === this.ports.config && !input.newSessionId
      && (!input.resumeSessionId || input.resumeSessionId === this.threadId);
  }

  start({ child, runId, release }: { child: ChildProcess; runId: string; release(): void }) {
    this.child = child;
    this.runId = runId;
    this.release = release;
    this.releaseIo = this.ports.observeChild({ child, runId });
    child.stdout?.on('data', this.stdout);
    child.stderr?.on('data', this.stderr);
    child.once('close', this.exited);
  }

  private stdout = (data: Buffer | string) => {
    try { this.scanner.scanControlLines(typeof data === 'string' ? data : this.decoder.write(data)); }
    catch { this.fail('Codex app-server sent invalid JSON (CODEX_LIVE_INVALID_FRAME).'); }
  };
  private stderr = (data: Buffer) => this.sink?.stderr(data);
  private exited = () => { void this.stop(true); };

  private send(frame: Frame) {
    this.child.stdin?.write(JSON.stringify(frame) + '\n');
  }

  private rpc(method: string, params: Frame = {}) {
    const id = ++this.id;
    return new Promise<Frame>((resolve, reject) => {
      const settle = (frame: Frame) => {
        cancel();
        this.pending.delete(id);
        // Refusals keep credentials and raw CLI configuration out of chat logs.
        if (frame.error) reject(new Error(`Codex app-server refused ${method}.`));
        else resolve(frame.result as Frame);
      };
      const cancel = this.ports.live.scheduler.schedule({ delayMs: 15_000, callback: () => settle({ error: true }) });
      this.pending.set(id, settle);
      this.send({ id, method, params });
    });
  }

  private respond(frame: Frame) {
    const params = frame.params as Frame | undefined;
    // Only the currently dispatched owner's turn can receive a one-time approval.
    const ownerTurn = this.owner && params?.threadId === this.threadId && params?.turnId === this.turnId && !!this.turnId;
    // As with exec, interactive escalation is declined. Configured owner permissions apply directly.
    const message = ownerTurn ? 'Interactive approval is unavailable (CODEX_LIVE_APPROVAL_DECLINED).'
      : 'No owner turn can authorize this request (CODEX_LIVE_OWNER_REQUIRED).';
    switch (frame.method) {
      case 'item/commandExecution/requestApproval':
      case 'item/fileChange/requestApproval':
        return this.send({ id: frame.id, result: { decision: 'decline' } });
      case 'item/permissions/requestApproval':
        return this.send({ id: frame.id, result: { permissions: {}, scope: 'turn' } });
      default:
        return this.send({ id: frame.id, error: { code: -32601, message } });
    }
  }

  private receive(frame: Frame) {
    if (frame.method && frame.id !== undefined) return this.respond(frame);
    if (typeof frame.id === 'number') return this.pending.get(frame.id)?.(frame);
    const params = frame.params as Frame | undefined;
    // Thread status, sibling tasks and notifications after a turn ends are not run output.
    if (!this.owner || params?.threadId !== this.threadId) return;
    const turn = params?.turn as Frame | undefined;
    if (frame.method === 'turn/started' && !this.turnId) this.turnId = turn?.id as string;
    if ((turn?.id ?? params?.turnId) !== this.turnId || !this.turnId) return;
    if (frame.method === 'thread/tokenUsage/updated') this.usage = (params?.tokenUsage as Frame)?.last as Frame ?? {};
    for (const event of codexLiveFrames(frame.method, params!, this.usage)) this.emit(event);
    if (frame.method === 'turn/completed') this.complete(turn?.status === 'completed' ? 0 : 1);
  }

  private emit(frame: Frame) { this.sink?.stdout(JSON.stringify(frame) + '\n'); }

  private async initialize(resume: string | null | undefined) {
    try {
      await this.rpc('initialize', { clientInfo: { name: 'jini', version: '1' } });
    } catch {
      // No prompt was submitted, so the daemon can still safely run the original exec invocation.
      this.ports.warn({ message: 'Codex app-server did not initialize. Using per-turn Codex exec (CODEX_APP_SERVER_UNAVAILABLE).' });
      return false;
    }
    this.send({ method: 'initialized' });
    const result = await (resume ? this.rpc('thread/resume', { threadId: resume }) : this.rpc('thread/start'));
    const thread = result?.thread as Frame | undefined;
    if (typeof thread?.id !== 'string') throw new Error('Codex app-server returned no thread ID (CODEX_LIVE_THREAD_ID_MISSING).');
    this.threadId = thread.id;
    return true;
  }

  private async updateHome(home: NonNullable<LiveBinding['staged']['home']>) {
    const target = join(this.home!.path, 'config.toml');
    // Replace the config atomically before asking the server to reload its MCP credentials.
    await copyFile(join(home.path, 'config.toml'), target + '.next');
    await rename(target + '.next', target);
    await this.rpc('config/mcpServer/reload');
  }

  async bind({ input, staged }: LiveBinding) {
    this.idleTimer?.();
    this.runId = input.runId;
    this.bound = true;
    const unsubscribe = this.ports.onCancelRequested({ runId: input.runId, listener: () => { void this.stop(); } });
    try {
      if (!await this.prepare(staged.home, input.resumeSessionId)) return;
      this.closeTools = staged.closeToolConnection;
      const ownerMessageId = randomUUID();
      return { child: this.child, turn: {
        ownerMessageId, sessionId: this.threadId,
        attach: (sink: LiveTurnSink<Platform>) => { this.sink = sink; },
        dispatch: (prompt: { prompt: string; imagePaths: readonly string[] }) => { void this.dispatch(prompt); },
        complete: () => this.complete(0), peer() {}, stop: () => this.interrupt(),
      } };
    } finally { unsubscribe(); }
  }

  private async prepare(home: LiveBinding['staged']['home'], resume: string | null | undefined) {
    if (this.threadId) {
      if (home) await this.updateHome(home);
      return !this.closing;
    }
    if (!await this.initialize(resume) || this.closing) {
      await this.stop();
      return false;
    }
    if (home) this.home = { path: home.path, cleanup: home.retain() };
    return true;
  }

  private async dispatch({ prompt, imagePaths }: { prompt: string; imagePaths: readonly string[] }) {
    if (this.closing || !this.sink) return;
    this.owner = true;
    this.usage = {};
    this.emit({ type: 'thread.started', thread_id: this.threadId });
    try {
      const result = await this.rpc('turn/start', { threadId: this.threadId, input: [
        { type: 'text', text: prompt, text_elements: [] },
        ...imagePaths.map(path => ({ type: 'localImage', path })),
      ] });
      // An immediately completed turn may have settled before the RPC reply is delivered.
      if (!this.owner) return;
      this.turnId = (result.turn as Frame).id as string;
      if (this.cancelPending) await this.interrupt();
    } catch { this.fail('Codex app-server could not start the owner turn (CODEX_LIVE_TURN_START_FAILED).'); }
  }

  private async interrupt() {
    this.cancelPending = true;
    // Cancellation can arrive before the turn ID. Recheck after the start reply.
    if (!this.turnId) return;
    this.owner = false;
    try { await this.rpc('turn/interrupt', { threadId: this.threadId, turnId: this.turnId }); }
    catch { this.ports.warn({ message: 'Codex did not acknowledge interrupt (CODEX_LIVE_INTERRUPT_FAILED).' }); }
    finally { await this.stop(); }
  }

  private fail(message: string) {
    this.sink?.fail(message);
    void this.stop();
  }

  private complete(code: number) {
    const sink = this.sink;
    if (!sink) return;
    this.sink = undefined;
    this.owner = false;
    this.turnId = undefined;
    this.cancelPending = false;
    this.ports.live.revoke?.({ runId: this.runId });
    this.ports.clearRun({ runId: this.runId });
    this.finishing = this.finishTurn(sink, code).finally(() => this.releaseTurn());
  }

  private async finishTurn(sink: LiveTurnSink<Platform>, code: number) {
    await this.closeTools?.().catch(() => this.ports.warn({ message: 'Codex tool connection did not close cleanly (CODEX_LIVE_TOOL_CLOSE_FAILED).' }));
    await sink.finish(code, null);
  }

  private releaseTurn() {
    this.bound = false;
    for (const resolve of this.waiters.splice(0)) resolve();
    if (this.closing) return;
    this.ports.live.pool.touch(this);
    this.idleTimer = this.ports.live.scheduler.schedule({ delayMs: this.ports.live.idleMs, callback: () => { void this.stop(); } });
  }

  stop(exited = false): Promise<void> {
    this.closing ??= Promise.resolve().then(() => this.dispose(exited)).finally(() => {
      this.ports.forget({ crashed: exited });
      this.release?.();
      this.releaseTurn();
    });
    return this.closing;
  }

  private async dispose(exited: boolean) {
    this.idleTimer?.();
    for (const settle of this.pending.values()) settle({ error: true });
    if (exited) this.sink?.fail('Codex app-server exited before finishing the turn (CODEX_LIVE_EXITED).');
    this.complete(1);
    this.child?.stdout?.off('data', this.stdout);
    this.child?.stderr?.off('data', this.stderr);
    this.child?.off('close', this.exited);
    try {
      if (this.child && !exited) await this.ports.terminateChild({ child: this.child, runId: this.runId });
      await this.finishing;
    } finally {
      this.releaseIo?.();
      await this.home?.cleanup();
    }
  }
}
