import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { PersonalToolBinding } from '@jini-ai/core';
import type { Frame, LiveBinding, LiveTurnSink, RuntimeLiveSession, RuntimeLiveSessionPorts } from '@jini-ai/core/contracts/agents/live-chat-session';
import { deleteTurn } from '../../native-delete-turn.js';
import { DeleteRequests } from './delete-requests.js';
import { codexResumeOverrides } from './live-launch.js';
import { codexLiveFrames } from './live-stream.js';
import { addCodexUsage, type CodexReplyUsage } from './live-usage.js';
import {
  CodexPersonalApprovals, codexAskingThreadParams, codexCanAsk, codexThreadAsks, listCodexPluginServers,
} from './personal-tool-approval.js';

function configuredApprovalPolicy(config: unknown) {
  return (config as Frame | undefined)?.approval_policy;
}

type Platform = { child: ChildProcess; stderr: Buffer; signal: NodeJS.Signals };
type Ports = RuntimeLiveSessionPorts<Platform>;

export function createCodexLiveSession(ports: Ports): RuntimeLiveSession<Platform> {
  return new CodexLiveSession(ports);
}

class CodexLiveSession implements RuntimeLiveSession<Platform> {
  private child!: ChildProcess;
  private threadId?: string;
  private turnId: string | undefined;
  private runId = '';
  private release?: () => void;
  private releaseIo?: () => void;
  private idleTimer?: () => void;
  private closing?: Promise<void>;
  private closeRequested = false;
  private finishing?: Promise<void>;
  private sink: LiveTurnSink<Platform> | undefined;
  private owner = false;
  private threadApprovalPolicy: unknown;
  private launchApprovalPolicy: unknown;
  private readOnly = false;
  private deletes: DeleteRequests | undefined;
  private personal: PersonalToolBinding | undefined;
  private asks = false;
  private unlistedPlugins = false;
  private cwd: string | undefined;
  private readonly approvals = new CodexPersonalApprovals();
  private usage: CodexReplyUsage | undefined;
  private readonly streamedItems = new Set<unknown>();
  private cancelPending = false;
  private cancelInterruptTimer: (() => void) | undefined;
  private bound = true;
  private id = 0;
  private waiters: (() => void)[] = [];
  private pending = new Map<number, (frame: Frame) => void>();
  private scratchKey?: string;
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

  private rpc(method: string, params?: Frame) {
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

  /** Only the currently dispatched owner's turn can receive a one-time approval. */
  private isOwnerTurn(params: Frame | undefined) {
    return this.owner && params?.threadId === this.threadId && params?.turnId === this.turnId && !!this.turnId;
  }

  private respond(frame: Frame) {
    const ownerTurn = this.isOwnerTurn(frame.params as Frame | undefined);
    // As with exec, interactive escalation is declined. Configured owner permissions apply directly:
    // a delete card cannot authorize other permission changes, and ordinary work keeps the owner's
    // launch policy.
    const message = ownerTurn ? 'Interactive approval is unavailable (CODEX_LIVE_APPROVAL_DECLINED).'
      : 'No owner turn can authorize this request (CODEX_LIVE_OWNER_REQUIRED).';
    switch (frame.method) {
      case 'mcpServer/elicitation/request':
        if (this.asks) return void this.elicit(frame);
        return this.send({ id: frame.id, error: { code: -32601, message } });
      case 'item/commandExecution/requestApproval':
      case 'item/fileChange/requestApproval':
        return void this.respondDelete(frame, ownerTurn ? this.deletes : undefined);
      case 'item/permissions/requestApproval':
        return this.send({ id: frame.id, result: { permissions: {}, scope: 'turn' } });
      default:
        return this.send({ id: frame.id, error: { code: -32601, message } });
    }
  }

  private async respondDelete(frame: Frame, deletes: DeleteRequests | undefined) {
    const accepted = deletes && await deletes.approve(frame.method, frame.params as Frame, { launchPolicy: this.launchApprovalPolicy, readOnly: this.readOnly }).catch(() => false);
    if (this.closing) return;
    const open = this.owner && !this.cancelPending && this.deletes === deletes;
    // Plain acceptance decides only this call. Applying a proposed rule needs a different reply.
    this.send({ id: frame.id, result: { decision: accepted && open ? 'accept' : 'decline' } });
  }

  private async elicit(frame: Frame) {
    const params = frame.params as Frame;
    // Codex can omit the turn id here; the thread and an open owner turn still have to match.
    const open = () => this.owner && !this.closing && params.threadId === this.threadId;
    const { principalId, chatId } = this.ports.chat;
    const approved = open() && (params.turnId == null || params.turnId === this.turnId) && !!this.personal
      && await this.approvals.approve({ binding: this.personal, params, callId: `${this.runId}:${String(frame.id)}`,
        turn: { conversationId: chatId, principalId, turnId: this.runId } });
    if (!this.closing) this.send({ id: frame.id, result: { action: approved ? 'accept' : 'decline', content: null, _meta: null } });
  }

  private receive(frame: Frame) {
    if (frame.method && frame.id !== undefined) return this.respond(frame);
    if (typeof frame.id === 'number') return this.pending.get(frame.id)?.(frame);
    this.receiveNotification(frame.method, frame.params as Frame | undefined);
  }

  private receiveNotification(method: unknown, params: Frame | undefined) {
    // Thread status, sibling tasks and notifications after a turn ends are not run output.
    if (!this.owner || !params || params.threadId !== this.threadId) return;
    if (!this.matchesTurn(method, params)) return;
    this.deletes?.observe(method, params);
    this.approvals.observe(method, params, this.personal);
    this.routeNotification(method, params);
  }

  private matchesTurn(method: unknown, params: Frame) {
    const turn = params.turn as Frame | undefined;
    const turnId = turn?.id ?? params.turnId;
    // The start notification can precede the response to our turn/start request.
    if (method === 'turn/started' && typeof turnId === 'string') this.turnId ??= turnId;
    return !!this.turnId && turnId === this.turnId;
  }

  private routeNotification(method: unknown, params: Frame) {
    if (method === 'thread/tokenUsage/updated') this.captureUsage(params);
    for (const event of codexLiveFrames(method, params, this.usage, this.streamedItems)) this.emit(event);
    if (method === 'turn/completed') this.complete((params.turn as Frame).status === 'completed' ? 0 : 1);
  }

  private captureUsage(params: Frame) {
    this.usage = addCodexUsage(this.usage, params.tokenUsage as Frame | undefined);
  }

  private emit(frame: Frame) { this.sink?.stdout(JSON.stringify(frame) + '\n'); }

  private async initialize(resume: string | null | undefined, args: readonly string[]) {
    let server: Frame | undefined;
    try {
      // Granular approval policies are behind the experimental API opt-in.
      server = await this.rpc('initialize', { clientInfo: { name: 'jini', version: '1' },
        ...(this.personal ? { capabilities: { experimentalApi: true } } : {}) });
    } catch {
      if (this.closeRequested) throw this.closedError();
      // No prompt was submitted, so the daemon can still safely run the original exec invocation.
      this.ports.warn({ message: 'Codex app-server did not initialize. Using per-turn Codex exec (CODEX_APP_SERVER_UNAVAILABLE).' });
      return false;
    }
    this.send({ method: 'initialized' });
    const result = await this.openThread(resume, args, server?.userAgent);
    const thread = result?.thread as Frame | undefined;
    if (typeof thread?.id !== 'string') throw new Error('Codex app-server returned no thread ID (CODEX_LIVE_THREAD_ID_MISSING).');
    this.threadId = thread.id;
    // Reassert the effective thread approval policy on every turn. Keep the thread's sandbox profile,
    // since app-server's legacy sandbox response cannot describe every permission profile.
    // The sandbox is set when the thread starts or resumes, so turns do not repeat it.
    this.threadApprovalPolicy = result.approvalPolicy;
    this.readOnly = (result.sandbox as Frame | undefined)?.type === 'readOnly';
    return true;
  }

  /** Asks for approvals when this Codex can; otherwise, or if it refuses, opens the thread as before. */
  private async openThread(resume: string | null | undefined, args: readonly string[], userAgent: unknown) {
    const canAsk = !!this.personal && codexCanAsk({ userAgent });
    const config = await this.readLaunchPolicy(args, canAsk);
    const asking = canAsk ? await this.askingParams(config) : undefined;
    const asked = asking && await this.openAskingThread(resume, args, asking);
    const options = this.deletes ? { approvalPolicy: 'untrusted', approvalsReviewer: 'user' } : {};
    return asked ?? this.startOrResume(resume, args, options);
  }

  /** `undefined` when Codex refuses the approval settings. */
  private async openAskingThread(resume: string | null | undefined, args: readonly string[], asking: Frame) {
    try {
      const result = await this.startOrResume(resume, args, asking);
      this.asks = codexThreadAsks({ approvalPolicy: result.approvalPolicy });
      return result;
    } catch {
      if (this.closeRequested) throw this.closedError();
      this.ports.warn({ message: 'Codex refused the approval settings for personal tools. Starting without them (CODEX_LIVE_PERSONAL_APPROVAL_UNSUPPORTED).' });
      return undefined;
    }
  }

  private startOrResume(resume: string | null | undefined, args: readonly string[], params: Frame) {
    return resume ? this.resumeThread(resume, args, params) : this.rpc('thread/start', params);
  }

  private async readLaunchPolicy(args: readonly string[], canAsk: boolean) {
    const launchPolicy = codexResumeOverrides({ args })?.approvalPolicy;
    const config = canAsk || (this.deletes && launchPolicy === undefined) ? await this.readConfig() : undefined;
    // The explicit launch override also takes precedence when resuming. Once the
    // thread starts, its reported policy describes the approval interception.
    this.launchApprovalPolicy = launchPolicy ?? configuredApprovalPolicy(config);
    return config;
  }

  private async readConfig() {
    try {
      // Without the working folder, the project's own configuration is left out.
      const read = await this.rpc('config/read', { includeLayers: false, cwd: this.cwd });
      return read.config;
    } catch {
      return undefined;
    }
  }

  private async askingParams(config: unknown) {
    try {
      if (config == null) throw new Error('Configuration unavailable.');
      const plugins = await listCodexPluginServers({ rpc: (method, params) => this.rpc(method, params), cwd: this.cwd });
      this.unlistedPlugins = !plugins.complete;
      if (this.unlistedPlugins) this.ports.warn({ message: 'Codex could not list every plugin MCP server (CODEX_LIVE_PLUGIN_APPROVAL_UNSUPPORTED).' });
      return codexAskingThreadParams({ config, hostServerName: this.ports.requiredServerName, pluginServers: plugins.servers, nativeDeletes: !!this.deletes });
    } catch {
      this.ports.warn({ message: 'Codex could not list the personal MCP servers (CODEX_LIVE_PERSONAL_APPROVAL_UNSUPPORTED).' });
      return undefined;
    }
  }

  private resumeThread(threadId: string, args: readonly string[], optional: Frame) {
    const overrides = codexResumeOverrides({ args });
    // The launch translation already refuses such arguments; never resume without them.
    if (!overrides) throw new Error('Codex resume cannot apply the launch policy (CODEX_LIVE_RESUME_POLICY_UNSUPPORTED).');
    return this.rpc('thread/resume', { threadId, ...overrides, ...optional });
  }

  private async updateHome(home: NonNullable<LiveBinding['staged']['home']>) {
    const target = join(this.home!.path, 'config.toml');
    // Replace the config atomically before asking the server to reload its MCP credentials.
    await copyFile(join(home.path, 'config.toml'), target + '.next');
    await rename(target + '.next', target);
    await this.rpc('config/mcpServer/reload');
    this.approvals.resetConnection();
  }

  async bind({ input, staged, launch }: LiveBinding) {
    this.idleTimer?.();
    this.runId = input.runId;
    this.bound = true;
    this.personal = staged.personalTools;
    const deletes = deleteTurn(input, staged);
    this.deletes = deletes && new DeleteRequests(deletes);
    this.cwd = input.cwd;
    let cancelled = false;
    const unsubscribe = this.ports.onCancelRequested({ runId: input.runId, listener: () => {
      cancelled = true;
      void this.stop();
    } });
    try {
      const ready = !cancelled && await this.prepare(staged.home, input.resumeSessionId, launch.invocation.args);
      // A cancelled handshake must never hand the prompt to a replacement child.
      if (cancelled) throw this.ports.launchError('The Codex message was cancelled before dispatch.', 'LIVE_CHAT_CANCELLED');
      if (!ready) return;
      this.closeTools = staged.closeToolConnection;
      const ownerMessageId = randomUUID();
      return { child: this.child, turn: {
        ownerMessageId, sessionId: this.threadId,
        ...(this.personal && this.asks && !this.unlistedPlugins ? { personalToolApproval: 'supported' as const } : {}),
        attach: (sink: LiveTurnSink<Platform>) => this.attach(sink),
        dispatch: (prompt: { prompt: string; imagePaths: readonly string[] }) => { void this.dispatch({ ...prompt, ownerMessageId }); },
        complete: () => this.complete(0), peer() {},
        // There is no protocol turn to interrupt until the daemon attaches its sink.
        stop: () => this.sink ? this.interrupt() : this.stop(),
      } };
    } catch (error) {
      await this.stop();
      throw error;
    } finally { unsubscribe(); }
  }

  private async refreshExisting(home: LiveBinding['staged']['home']) {
    try {
      if (home) await this.updateHome(home);
      if (this.closing) throw this.closedError();
      return true;
    } catch (error) {
      if (this.closeRequested) throw error;
      // The registry can start a fresh server with the current run's home before dispatch.
      this.ports.warn({ message: 'Codex could not reload the current tool configuration. Reconnecting (CODEX_LIVE_MCP_RELOAD_FAILED).' });
      await this.stop();
      return false;
    }
  }

  private async prepare(home: LiveBinding['staged']['home'], resume: string | null | undefined, args: readonly string[]) {
    if (this.threadId) return this.refreshExisting(home);
    if (!await this.initialize(resume, args)) {
      await this.stop();
      return false;
    }
    if (this.closing) throw this.closedError();
    if (home) this.home = { path: home.path, cleanup: home.retain() };
    const scratchKey = this.ports.adoptScratch({ runId: this.runId });
    if (scratchKey) this.scratchKey = scratchKey;
    return true;
  }

  private closedError() {
    return this.ports.launchError('The Codex chat closed before dispatch. Reopen it to continue.', 'LIVE_CHAT_CLOSED');
  }

  private attach(sink: LiveTurnSink<Platform>) {
    this.sink = sink;
    // The registry can close a chat while the daemon is publishing its awake status.
    // Defer finishing until the daemon has registered the run's input handle.
    if (this.closing) queueMicrotask(() => {
      if (this.sink !== sink) return;
      sink.fail(`${this.closedError().message} (LIVE_CHAT_CLOSED)`);
      this.complete(1);
    });
  }

  private async dispatch({ prompt, imagePaths, ownerMessageId }: { prompt: string; imagePaths: readonly string[]; ownerMessageId: string }) {
    if (this.closing || !this.sink) return;
    // Cancellation can arrive after the lifecycle attaches but before the prompt dispatches.
    if (this.cancelPending) return this.complete(1);
    this.owner = true;
    this.usage = undefined;
    this.streamedItems.clear();
    this.emit({ type: 'thread.started', thread_id: this.threadId });
    try {
      const result = await this.rpc('turn/start', { threadId: this.threadId, clientUserMessageId: ownerMessageId,
        approvalPolicy: this.threadApprovalPolicy, input: [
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
    this.deletes?.end();
    // Cancellation can arrive before the turn ID. Recheck after the start reply.
    if (!this.turnId || this.cancelInterruptTimer) return;
    const cancelTimer = this.ports.live.scheduler.schedule({ delayMs: 15_000, callback: () => {
      this.fail('Codex did not finish the interrupted turn (CODEX_LIVE_INTERRUPT_TIMEOUT).');
    } });
    this.cancelInterruptTimer = cancelTimer;
    try {
      await this.rpc('turn/interrupt', { threadId: this.threadId, turnId: this.turnId });
    } catch {
      // A cancelled turn may have finished while its interrupt response was in flight.
      if (this.cancelInterruptTimer === cancelTimer) this.fail('Codex did not acknowledge interrupt (CODEX_LIVE_INTERRUPT_FAILED).');
    }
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
    this.approvals.endTurn();
    this.deletes?.end();
    this.deletes = undefined;
    this.turnId = undefined;
    this.cancelPending = false;
    this.cancelInterruptTimer?.();
    this.cancelInterruptTimer = undefined;
    this.ports.live.revoke?.({ runId: this.runId });
    this.ports.clearRun({ runId: this.runId });
    this.finishing = this.finishTurn(sink, code).catch(() => {
      this.ports.warn({ message: 'Codex turn could not finish cleanly (CODEX_LIVE_FINISH_FAILED).' });
      void this.stop();
    }).finally(() => this.releaseTurn());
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
    if (!this.closing) this.closeRequested = !exited;
    this.closing ??= Promise.resolve().then(() => this.dispose(exited)).finally(() => {
      // A CLI without app-server may exit during initialize. Count only established sessions.
      this.ports.forget({ crashed: exited && this.threadId !== undefined });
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
    try {
      await this.detachChild(exited);
      await this.finishing;
    } finally {
      this.releaseIo?.();
      await this.home?.cleanup();
      if (this.scratchKey) await this.ports.cleanupScratch({ runId: this.scratchKey });
    }
  }

  private async detachChild(exited: boolean) {
    if (!this.child) return;
    this.child.stdout?.off('data', this.stdout);
    this.child.stderr?.off('data', this.stderr);
    this.child.off('close', this.exited);
    if (!exited) await this.ports.terminateChild({ child: this.child, runId: this.runId });
  }
}
