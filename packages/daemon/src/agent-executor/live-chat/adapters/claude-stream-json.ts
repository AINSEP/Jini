import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import type { AgentExecutorRunInput } from '../../contracts.js';
import { createControlScanner } from '../../child-input.js';
import { bindChildIoReporter, observeChildIo, terminateChildTreeBestEffort } from '../../event-cleanup.js';
import type { ExecutorScope, StagedLaunch } from '../../launch.js';
import { defaultReadMcpJsonFile, JINI_MCP_SERVER_KEY } from '../../mcp-json-file.js';
import { LiveChatLaunchError } from '../errors.js';
import { chatPeerIdentity, type LiveChatIdentity } from '../identity.js';
import { policyDigest } from '../policy-digest.js';
import type {
  BoundLiveTurn, Frame, LiveBinding, LiveChatAdapter, LiveLaunch, LiveSession, LiveSessionPorts, LiveTurnSink,
} from '../session.js';

type Peer = { id: string; uuid: string; sender: string; text: string };

/** One control request's outcome: Claude's refusal text, if any, and its per-server errors. */
type ControlReply = { ok: boolean; error?: string; errors: Record<string, string> };

/**
 * Claude Code's `mcp_set_servers` spreads `args` for every stdio server, so an entry written as
 * `{ command }` with no `args` fails there ("Spread syntax requires ...iterable not be null or
 * undefined") even though the same entry loads from an MCP config file. Give every stdio entry an
 * explicit type and an `args` array. `env` is merged as an object, where a missing value is safe.
 * @complexity O(servers). @overallScore 100
 */
export function normalizeMcpServers(servers: Frame): Frame {
  return Object.fromEntries(Object.entries(servers).map(([name, entry]) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [name, entry];
    const server = entry as Frame;
    const stdio = server.type === 'stdio' || (server.type === undefined && typeof server.command === 'string');
    return [name, stdio ? { ...server, type: 'stdio', args: Array.isArray(server.args) ? server.args : [] } : server];
  }));
}

function refused(what: string, reply: ControlReply): LiveChatLaunchError {
  return new LiveChatLaunchError(`Claude Code refused ${what} for this chat: ${reply.error ?? 'no reason given'}. Send your message again; if it keeps failing, report this message with your Claude Code version.`, 'LIVE_CHAT_CONTROL_REFUSED');
}

function serverErrors(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object') return {};
  return Object.fromEntries(Object.entries(value).map(([name, error]) => [name, typeof error === 'string' ? error : JSON.stringify(error)]));
}

/** How long an owner turn waits for an interrupted peer turn to end before the process is replaced. */
export const PEER_INTERRUPT_BARRIER_MS = 2_000;

function canReuseProcess({ scope, staged }: { scope: ExecutorScope; staged: StagedLaunch }) {
  const { prepared: { resources, admitted: { input, def, streamFormat }, lock, mcpBridge }, invocation } = staged;
  return streamFormat === 'claude-stream-json' && def.promptInputFormat === 'stream-json'
    && !invocation.windowsVerbatimArguments && !resources.preparedClaudeConfigDir && !resources.preparedRunHome
    && !lock.hold && (!mcpBridge || 'mcpJsonPath' in mcpBridge) && !scope.options.continuation
    && !!input.filesystemRuntimeTempBase;
}

function liveMcpPath(staged: StagedLaunch): { bridgeRequired: boolean; path: string | undefined } {
  const { resources } = staged.prepared;
  const http = resources.preparedHttpMcp;
  return {
    bridgeRequired: Boolean(http || staged.prepared.mcpBridge),
    path: http?.mcpJsonPath ?? resources.preparedPersonalMcp?.path ?? resources.writtenMcpJsonPath,
  };
}

/** Compare the actual command and policy, replacing only daemon-owned ephemeral paths.
 * Credentials stay out of both the registry and argv. */
async function claudeLiveLaunch({ scope, staged, chat }: { scope: ExecutorScope; staged: StagedLaunch; chat: LiveChatIdentity }): Promise<LiveLaunch | undefined> {
  const { prepared: { admitted: { input, def, overlay } }, invocation, childEnv } = staged;
  const strategies = scope.agentRuntime.strategies.for({ def });
  const prepare = strategies.liveChatLaunch ?? strategies.warmClaudeLaunch;
  if (!prepare || !canReuseProcess({ scope, staged })) return;
  const { bridgeRequired, path } = liveMcpPath(staged);
  if (bridgeRequired && !path) return;
  const { key, name } = chatPeerIdentity({ cwd: input.cwd, chat, agentId: def.id });
  const warm = prepare({ command: invocation.command, argv: invocation.args, name,
    runtimeTemp: input.filesystemRuntimeTempBase, capabilities: scope.agentRuntime.defs.capabilities({ defId: def.id }), mcpPath: path });
  if (!warm) return;
  const { servers, bridge, personal } = await readLiveServers({ path, required: bridgeRequired });
  const config = JSON.stringify([invocation.command, warm.comparable, childEnv, input.cwd, input.nativeCapabilities,
    input.model, input.reasoning, input.extraAllowedDirs, input.readOnlyExtraDirs, input.permissionMode,
    input.filesystemAccess, input.subagentStartContext, overlay.systemPromptOverlay, Boolean(bridge), personal]);
  const paths = [input.filesystemTempDir, input.filesystemRuntimeTempBase, path];
  return { key, name, config: policyDigest({ config, paths }), invocation: { ...invocation, args: warm.args }, servers, setOwner: warm.setOwner };
}

/** The run's MCP servers, split into the jini bridge and the owner's own. `required`: the bridge must be there. */
async function readLiveServers({ path, required }: { path: string | undefined; required: boolean }) {
  const servers: Frame = path ? JSON.parse(await defaultReadMcpJsonFile({ path })).mcpServers : {};
  const { [JINI_MCP_SERVER_KEY]: bridge, ...personal } = servers;
  if (required && !bridge) throw new LiveChatLaunchError('The private tool configuration is missing. Reopen the chat and try again.', 'LIVE_CHAT_CONFIG_MISSING');
  return { servers, bridge, personal };
}

function ownerGate({ setOwner }: Pick<LiveLaunch, 'setOwner'>) {
  let active = false;
  return (next: boolean) => {
    if (next === active) return;
    setOwner({ active: next });
    active = next;
  };
}

/** Claude Code's stream-json control protocol: one process per chat, tools gated to owner turns. */
export const claudeStreamJsonAdapter: LiveChatAdapter = {
  launch: claudeLiveLaunch,
  createSession: ports => new ClaudeStreamJsonSession(ports),
};

// The pool keys LRU order by identity, so the session must be the very object it reserved.
class ClaudeStreamJsonSession implements LiveSession {
  private readonly setOwner: ReturnType<typeof ownerGate>;
  private child!: ChildProcess;
  private sessionId: string | undefined;
  private scratchKey: string | undefined;
  private release: (() => void) | undefined;
  private cancelTimer: (() => void) | undefined;
  private closing: Promise<void> | undefined;
  private crashed = false;
  private settling: Promise<void> | undefined;
  private sink: LiveTurnSink | undefined;
  private binding = true;
  /** A bind is running or its turn is not attached yet. */
  private claimed = false;
  private initialized = false;
  private runId = '';
  private ownerMessageId = '';
  private owner = false;
  private denied = true;
  private failed = false;
  private pending: { id: string; settle(reply: ControlReply): void } | undefined;
  private peerTurn: Peer | undefined;
  private peerDone: Promise<void> | undefined;
  private resolvePeer: (() => void) | undefined;
  /** An owner message the CLI replayed inside a peer turn; re-sent once the interrupted peer turn ends. */
  private barrier: { message: unknown; cancel(): void } | undefined;
  private idleWaiters: (() => void)[] = [];
  private lastOwnerRun = '';
  private releaseIo: (() => void) | undefined;
  private abortEndpoint: (() => void) | undefined;
  private reply = '';
  private writes = Promise.resolve();
  private readonly seen = new Set<string>();
  private readonly decoder = new StringDecoder('utf8');
  private readonly scanner = createControlScanner({ feed: line => this.feed(line) });
  private parser: ReturnType<ClaudeStreamJsonSession['idleParser']>;

  constructor(private readonly ports: LiveSessionPorts) {
    this.setOwner = ownerGate(ports);
    this.parser = this.idleParser();
  }

  get chat() { return this.ports.chat; }
  active() { return this.binding || !!this.sink; }
  idle() { return !this.active() && !this.peerTurn && !this.closing; }

  whenIdle(): Promise<void> {
    // While closing, wait for the close rather than resolve at once: a waiter would otherwise spin on microtasks.
    if (this.closing) return this.closing.then(() => undefined, () => undefined);
    if (!this.active()) return Promise.resolve();
    return new Promise(resolve => { this.idleWaiters.push(resolve); });
  }

  private notifyIdle() {
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const resolve of waiters) resolve();
  }

  compatible({ launch, input }: Pick<LiveBinding, 'launch' | 'input'>) {
    return !this.closing && launch.config === this.ports.config && !input.newSessionId
      && (!input.resumeSessionId || input.resumeSessionId === this.sessionId);
  }

  private touch() {
    this.cancelTimer?.();
    this.ports.live.pool.touch(this);
    if ((!this.binding || this.peerTurn) && !this.sink && !this.closing) {
      this.cancelTimer = this.ports.live.scheduler.schedule({ delayMs: this.ports.live.idleMs, callback: () => { void this.stop(); } });
    }
  }

  private save({ event, answer, status }: { event: Peer; answer?: string; status: 'received' | 'answered' | 'interrupted' }) {
    const ownerRunId = this.owner ? this.runId : this.lastOwnerRun || this.runId;
    const { workspaceId, principalId, chatId } = this.ports.chat;
    const record = { id: event.id, chat: { workspaceId, principalId, chatId }, address: this.ports.address,
      plane: 'native' as const, mode: 'gated' as const, messageId: event.uuid, sender: event.sender, text: event.text,
      status, ...(answer ? { reply: answer } : {}), ownerRunId, at: Date.now() };
    this.writes = this.writes.then(() => this.ports.live.record(record)).catch(() => {
      this.ports.scope.logger.warn({ message: 'The peer message could not be saved. Check the site connection and ask the sender to resend.' });
    });
  }

  private peer(event: Frame) {
    const { uuid, sender, text } = event;
    if (typeof uuid !== 'string' || typeof sender !== 'string' || typeof text !== 'string' || this.seen.has(uuid)) return;
    this.seen.add(uuid);
    if (this.seen.size > 2048) this.seen.delete(this.seen.values().next().value!);
    const message = { id: randomUUID(), uuid, sender, text };
    this.save({ event: message, status: 'received' });
    if (!this.owner) {
      this.peerTurn = message;
      this.peerDone ??= new Promise<void>(resolve => { this.resolvePeer = resolve; });
    }
    this.touch();
  }

  private idleParser() {
    return this.ports.scope.agentRuntime.streams.claude({ onEvent: event => {
      if (event.type === 'peer_message') this.peer(event);
      if (this.peerTurn && event.type === 'text_delta' && typeof event.delta === 'string') this.reply += event.delta;
    } });
  }

  private finishPeer() {
    this.parser.flush();
    const interrupted = !!this.barrier;
    if (this.peerTurn && this.reply) this.save({ event: this.peerTurn, answer: this.reply, status: interrupted ? 'interrupted' : 'answered' });
    this.peerTurn = undefined;
    this.resolvePeer?.();
    this.resolvePeer = undefined;
    this.peerDone = undefined;
    this.reply = '';
    this.parser = this.idleParser();
    this.touch();
    if (interrupted) this.resendOwner();
  }

  private send(frame: Frame) {
    this.child.stdin!.write(JSON.stringify(frame) + '\n', 'utf8');
  }

  private control(request: Frame) {
    return new Promise<ControlReply>(resolve => {
      const id = randomUUID();
      const cancel = this.ports.live.scheduler.schedule({ delayMs: 15_000, callback: () => this.pending?.settle({ ok: false, error: 'no answer within 15 s', errors: {} }) });
      this.pending = { id, settle: reply => { this.pending = undefined; cancel(); resolve(reply); } };
      this.send({ type: 'control_request', request_id: id, request });
    });
  }

  private settleControl(frame: Frame) {
    const response = frame.response as Frame | undefined;
    if (!this.pending || !response || response.request_id !== this.pending.id) return;
    const body = response.response as Frame | undefined;
    const error = typeof response.error === 'string' ? response.error : undefined;
    this.pending.settle({ ok: response.subtype === 'success', ...(error ? { error } : {}), errors: serverErrors(body?.errors) });
  }

  // PreToolUse runs before native, personal and delegated tools, including bypass mode.
  // Only a replay of our fresh owner UUID opens it. A peer never acquires the next run's grant.
  private handleControl(frame: Frame) {
    const request = frame.request as Frame | undefined;
    const allowed = this.owner && !this.denied && !!this.sink && !this.closing;
    const reason = 'Tools are disabled for peer messages. Ask the chat owner to send a new request.';
    const result = request?.subtype === 'hook_callback' && request.callback_id === 'owner-turn'
      ? allowed ? {} : { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }
      : { behavior: 'deny', message: reason };
    this.send({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id, response: result } });
  }

  /**
   * Strict interrupt barrier: the CLI folded the owner's message into a running peer turn, where tools
   * are denied. Interrupt the peer turn, then re-send the owner message under a fresh uuid once its
   * `result` arrives. If it does not end within {@link PEER_INTERRUPT_BARRIER_MS}, replace the process.
   */
  private raiseBarrier(frame: Frame) {
    if (this.barrier) return;
    const cancel = this.ports.live.scheduler.schedule({ delayMs: PEER_INTERRUPT_BARRIER_MS, callback: () => {
      if (!this.barrier) return;
      this.barrier = undefined;
      this.sink?.fail('A peer reply overlapped your request and did not stop. Your conversation is saved. Send your message again.');
      void this.stop();
    } });
    this.barrier = { message: frame.message, cancel };
    this.send({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'interrupt' } });
  }

  private resendOwner() {
    const barrier = this.barrier;
    this.barrier = undefined;
    if (!barrier || !this.sink || this.closing) return;
    barrier.cancel();
    // TODO(S7, design §13): probe whether Claude Code replays the interrupted owner uuid after this
    // resend. If it does, that late replay no longer matches `ownerMessageId` and is ignored, which is
    // safe, but the probe must confirm it is not counted as a second owner message.
    this.ownerMessageId = randomUUID();
    this.send({ type: 'user', message: barrier.message, uuid: this.ownerMessageId });
  }

  private acceptReplay(frame: Frame) {
    const origin = frame.origin as Frame | undefined;
    if (origin?.kind === 'peer') {
      this.denied = true;
      this.setOwner(false);
      return true;
    }
    if (!this.sink || this.owner || frame.uuid !== this.ownerMessageId || (origin && origin.kind !== 'human')) return true;
    if (this.peerTurn) {
      this.raiseBarrier(frame);
      return false;
    }
    this.setOwner(true);
    this.lastOwnerRun = this.runId;
    this.owner = true;
    this.denied = false;
    return true;
  }

  private feed(line: string) {
    let frame: Frame;
    try { frame = JSON.parse(line); } catch { return; }
    if (!frame || this.closing) return;
    if (frame.type === 'control_response') return this.settleControl(frame);
    if (frame.type === 'control_request') return this.handleControl(frame);
    if (frame.type === 'user' && !this.acceptReplay(frame)) return;
    if (typeof frame.session_id === 'string' && frame.session_id) this.sessionId = frame.session_id;
    this.route(frame, line + '\n');
  }

  private route(frame: Frame, chunk: string) {
    if (this.sink && (this.owner || (frame.type === 'system' && !this.peerTurn))) {
      this.failed ||= frame.type === 'result' && frame.is_error === true;
      this.sink.stdout(chunk);
      return;
    }
    this.parser.feed({ chunk });
    if (frame.type === 'result') this.finishIdleResult(frame);
  }

  private finishIdleResult(frame: Frame) {
    if (this.sink && !this.peerTurn && !this.owner && !this.barrier) {
      this.sink.fail('Claude did not acknowledge this message. Reconnect the chat before trying again.');
      void this.stop();
    }
    if (!this.reply && typeof frame.result === 'string') this.reply = frame.result;
    this.finishPeer();
  }

  private readonly stdout = (data: Buffer | string) => {
    try { this.scanner.scanControlLines(typeof data === 'string' ? data : this.decoder.write(data)); }
    catch {
      this.sink?.fail('Claude sent an unreadable response or lost its private folder. Reopen the chat to reconnect.');
      void this.stop();
    }
  };
  private readonly stderr = (data: Buffer) => this.sink?.stderr(data);

  start({ child, runId, release }: { child: ChildProcess; runId: string; release(): void }) {
    const { scope } = this.ports;
    this.child = child;
    this.runId = runId;
    this.release = release;
    this.releaseIo = observeChildIo({ child, runId, reportIo: bindChildIoReporter({ logger: scope.logger, reporter: scope.options.reporter }) });
    child.stdout?.on('data', this.stdout);
    child.stderr?.on('data', this.stderr);
    child.once('close', this.exitedListener);
    const temps = scope.filesystemTemps.get(runId);
    if (temps) {
      this.scratchKey = randomUUID();
      scope.filesystemTemps.set(this.scratchKey, temps);
      scope.filesystemTemps.delete(runId);
    }
  }

  private takeSink() {
    const current = this.sink;
    this.sink = undefined;
    this.abortEndpoint?.();
    this.abortEndpoint = undefined;
    if (current) this.ports.live.revoke?.({ runId: this.runId });
    this.denied = true;
    this.owner = false;
    this.ports.scope.liveRunInputs.delete(this.runId);
    this.ports.scope.liveRunRelays.delete(this.runId);
    return current;
  }

  private complete() {
    this.setOwner(false);
    const current = this.takeSink();
    if (!current) return;
    this.touch();
    this.settling = current.finish(this.failed ? 1 : 0, null)
      .catch(() => { void this.stop(); }).finally(() => { this.settling = undefined; this.notifyIdle(); });
  }

  private readonly exitedListener = () => {
    try {
      this.scanner.scanControlLines(this.decoder.end());
      this.scanner.flushControlTail();
    } catch {
      this.ports.scope.logger.warn({ message: 'Claude exited with an unreadable last message. Check the chat before retrying.' });
    } finally { void this.stop(true); }
  };

  private async detachChild(exited: boolean) {
    const { scope } = this.ports;
    const { child, runId } = this;
    try { this.setOwner(false); } catch {
      scope.logger.warn({ message: 'Claude’s tool gate did not close. Stopping the process and removing its private folder.' });
    }
    child.off('close', this.exitedListener);
    child.stdout?.off('data', this.stdout);
    child.stderr?.off('data', this.stderr);
    if (!exited) {
      child.stdin?.end();
      await terminateChildTreeBestEffort({ deps: scope.processTree, child, runId, phase: 'cancel', onCleanupFailure: scope.onCleanupFailure });
    }
  }

  private async dispose(exited: boolean) {
    const { scope } = this.ports;
    this.cancelTimer?.();
    this.barrier?.cancel();
    this.barrier = undefined;
    this.pending?.settle({ ok: false, error: 'the chat closed', errors: {} });
    const current = this.takeSink();
    if (this.child) await this.detachChild(exited);
    this.releaseIo?.();
    if (current) {
      if (exited) current.fail('Claude Code stopped unexpectedly. Your conversation is saved. Send another message to reconnect.');
      await current.finish(1, null).catch(() => scope.logger.warn({ message: 'Claude stopped before the answer could be saved. Reopen the chat to retry.' }));
    }
    if (this.peerTurn) this.finishPeer();
    await this.settling;
    await this.writes;
    if (this.scratchKey) await scope.cleanupFilesystemTemp({ runId: this.scratchKey });
  }

  stop(exited = false): Promise<void> {
    // Only a child that exited while no stop was requested counts towards the crash-loop guard.
    if (!this.closing) this.crashed = exited;
    this.closing ??= Promise.resolve().then(() => this.dispose(exited)).finally(() => {
      this.ports.forget({ crashed: this.crashed });
      this.release?.();
      this.notifyIdle();
    });
    return this.closing;
  }

  private canRetryWithFreshChild(reuse: boolean, input: AgentExecutorRunInput) {
    return reuse && !this.closing && !!input.resumeSessionId;
  }

  /**
   * Install the owner-turn hook once, then replace the tool servers. Only the engine's own server is
   * required: another server that fails to load is reported to the owner and left out.
   * @returns true when accepted, or the refusal to report (the caller may retry with a fresh child).
   */
  private async acceptPolicy({ servers }: LiveLaunch, runId: string): Promise<true | LiveChatLaunchError> {
    if (!this.initialized && !this.closing) {
      const reply = await this.control({ subtype: 'initialize', hooks: { PreToolUse: [{ hookCallbackIds: ['owner-turn'] }] } });
      this.initialized = reply.ok;
      if (!reply.ok) return refused('the permission hook', reply);
    }
    if (!this.initialized || this.closing) return refused('the permission hook', { ok: false, error: 'the chat closed', errors: {} });
    if (!Object.keys(servers).length) return true;
    const reply = await this.control({ subtype: 'mcp_set_servers', servers: normalizeMcpServers(servers) });
    if (!reply.ok) return refused('the tool servers', reply);
    const { [JINI_MCP_SERVER_KEY]: required, ...optional } = reply.errors;
    if (required !== undefined) {
      return new LiveChatLaunchError(`Claude Code could not load the "${JINI_MCP_SERVER_KEY}" tool server this chat needs: ${required}. Send your message again; if it keeps failing, report this message with your Claude Code version.`, 'LIVE_CHAT_TOOL_SERVER_FAILED');
    }
    for (const [name, error] of Object.entries(optional)) {
      const detail = `The "${name}" tool server did not load, so its tools are not available in this chat: ${error}. Check that server's settings.`;
      this.ports.scope.logger.warn({ message: detail });
      await this.ports.scope.lifecycle.emit({ runId, input: { event: 'agent', data: { type: 'status', label: 'mcp_server_unavailable', detail } } });
    }
    return true;
  }

  private openTurn({ input, staged, reuse }: Pick<LiveBinding, 'input' | 'staged'> & { reuse: boolean }): BoundLiveTurn {
    if (this.closing || this.peerTurn) throw new LiveChatLaunchError('Claude is handling a peer reply. Send your message again when it finishes.', 'LIVE_CHAT_PEER_ACTIVE');
    this.sessionId ??= input.resumeSessionId ?? input.newSessionId ?? undefined;
    const http = staged.prepared.resources.preparedHttpMcp;
    // Stop accepting calls synchronously at the result boundary. The normal staged
    // cleanup awaits this same close promise before publishing the terminal event.
    if (http) this.abortEndpoint = () => {
      void http.cleanup().catch(() => this.ports.scope.logger.warn({ message: 'The tool connection did not close cleanly. Restart the site daemon.' }));
    };
    return { child: this.child, turn: {
      ownerMessageId: this.ownerMessageId, sessionId: reuse ? this.sessionId : undefined,
      complete: () => this.complete(), peer: event => this.peer(event), stop: () => this.stop(),
      attach: value => { this.sink = value; this.binding = false; this.claimed = false; },
    } };
  }

  /**
   * The registry queues owner turns so only one binds at a time. A second bind would take over the
   * first turn's run id, owner message and control slot, so refuse it rather than corrupt the first.
   */
  private claim() {
    if (this.claimed || this.sink) throw new LiveChatLaunchError('Claude is already answering in this chat. Send your message again when it finishes.', 'LIVE_CHAT_BUSY');
    this.claimed = true;
  }

  async bind({ input, launch, staged }: LiveBinding): Promise<BoundLiveTurn | undefined> {
    this.claim();
    this.binding = true;
    const reuse = this.initialized;
    this.runId = input.runId;
    this.ownerMessageId = randomUUID();
    this.failed = false;
    const unsubscribe = this.ports.scope.lifecycle.onCancelRequested({ runId: this.runId, listener: () => { void this.stop(); } });
    try {
      if (this.settling) await this.settling;
      if (this.peerDone) await this.peerDone;
      this.cancelTimer?.();
      const policy = await this.acceptPolicy(launch, input.runId);
      if (policy !== true) {
        if (this.canRetryWithFreshChild(reuse, input)) {
          this.claimed = false;
          await this.stop();
          return;
        }
        throw policy;
      }
      if (this.peerDone) await this.peerDone;
      this.cancelTimer?.();
      return this.openTurn({ input, staged, reuse });
    } catch (error) { this.claimed = false; await this.stop(); throw error; }
    finally { unsubscribe(); }
  }
}
