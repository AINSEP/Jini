import type { ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { createTimeoutScheduler, type SchedulerPort } from '../scheduler.js';
import type { AgentExecutorRunInput } from './contracts.js';
import { createControlScanner } from './child-input.js';
import { bindChildIoReporter, observeChildIo, terminateChildTreeBestEffort } from './event-cleanup.js';
import type { ExecutorScope, StagedLaunch } from './launch.js';
import { defaultReadMcpJsonFile, JINI_MCP_SERVER_KEY } from './mcp-json-file.js';

type Chat = NonNullable<AgentExecutorRunInput['warmChat']>;
type Peer = { uuid: string; sender: string; text: string };
type Frame = Record<string, unknown>;

/** Only these fixed, actionable messages may be surfaced to the owner. */
export class WarmLaunchError extends Error {
  constructor(message: string, readonly code: WarmLaunchErrorCode = 'WARM_CHAT_LAUNCH_FAILED') {
    super(`${message} (${code})`);
    this.name = 'WarmLaunchError';
  }
}
export type WarmLaunchErrorCode = 'WARM_CHAT_LAUNCH_FAILED' | 'WARM_CHAT_CONFIG_MISSING' | 'WARM_CHAT_PEER_ACTIVE'
  | 'WARM_CHAT_CONTROL_REFUSED' | 'WARM_CHAT_TOOL_SERVER_FAILED';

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

function refused(what: string, reply: ControlReply): WarmLaunchError {
  return new WarmLaunchError(`Claude Code refused ${what} for this chat: ${reply.error ?? 'no reason given'}. Send your message again; if it keeps failing, report this message with your Claude Code version.`, 'WARM_CHAT_CONTROL_REFUSED');
}

function serverErrors(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object') return {};
  return Object.fromEntries(Object.entries(value).map(([name, error]) => [name, typeof error === 'string' ? error : JSON.stringify(error)]));
}
type Sink = {
  stdout(line: string): void;
  stderr(chunk: Buffer): void;
  fail(message: string): void;
  finish(code: number | null, signal: NodeJS.Signals | null): Promise<void>;
};

export interface WarmTurn {
  ownerMessageId: string;
  sessionId: string | undefined;
  attach(sink: Sink): void;
  complete(): void;
  peer(event: Frame): void;
  stop(): Promise<void>;
}

interface Slot { idle(): boolean; stop(): Promise<void> }

/** Share only capacity across site executors. Each executor owns its own conversation map. */
export function createWarmClaudePool({ limit = 4 }: { limit?: number } = {}) {
  const slots = new Set<Slot>();
  return {
    async reserve(slot: Slot) {
      const victim = slots.size >= limit ? [...slots].find(entry => entry.idle()) : undefined;
      if (!victim && slots.size >= limit) return false;
      if (victim) slots.delete(victim);
      slots.add(slot);
      if (victim) await victim.stop();
      return true;
    },
    touch(slot: Slot) { if (slots.delete(slot)) slots.add(slot); },
    release(slot: Slot) { slots.delete(slot); },
  };
}

export interface WarmClaudeOptions {
  hold(): () => void;
  revoke?(input: { runId: string }): void;
  persist(input: Peer & { runId: string; reply?: string }): Promise<void>;
  pool?: ReturnType<typeof createWarmClaudePool>;
  scheduler?: SchedulerPort;
}

function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function canReuseProcess({ scope, staged }: Pick<Admission, 'scope' | 'staged'>) {
  const { prepared: { resources, admitted: { input, def, streamFormat }, lock, mcpBridge }, invocation } = staged;
  return streamFormat === 'claude-stream-json' && def.promptInputFormat === 'stream-json'
    && !invocation.windowsVerbatimArguments && !resources.preparedClaudeConfigDir && !resources.preparedRunHome
    && !lock.hold && !mcpBridge && !scope.options.continuation && !!input.filesystemRoot;
}

/** The stable session name other CLIs see for this chat; the mailbox registers the same name. */
export function chatPeerIdentity({ cwd, chat, agentId }: { cwd: string; chat: Chat; agentId: string }) {
  const key = digest([cwd, chat.workspaceId, chat.principalId, chat.chatId, agentId]);
  const prefix = (chat.siteName || 'chat').toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 30) || 'chat';
  return { key, name: prefix + '-' + key.slice(0, 10) };
}

function policyDigest({ config, paths }: { config: string; paths: (string | null | undefined)[] }) {
  for (const temp of paths) {
    if (!temp) continue;
    const alias = temp.startsWith('/private/var/') ? temp.slice('/private'.length) : temp;
    config = config.replaceAll(alias, '<private>');
  }
  return digest(config);
}

/** Compare the actual command and policy, replacing only daemon-owned ephemeral paths.
 * Credentials stay out of both the registry and argv. */
async function warmLaunch({ scope, staged, chat }: { scope: ExecutorScope; staged: StagedLaunch; chat: Chat }) {
  const { prepared: { resources, admitted: { input, def, overlay } }, invocation, childEnv } = staged;
  const prepare = scope.agentRuntime.strategies.for({ def }).warmClaudeLaunch;
  if (!prepare || !canReuseProcess({ scope, staged })) return;
  const http = resources.preparedHttpMcp;
  const path = http?.mcpJsonPath;
  if (http && !path) return;
  const { key, name } = chatPeerIdentity({ cwd: input.cwd, chat, agentId: def.id });
  const warm = prepare({ command: invocation.command, argv: invocation.args, name,
    runtimeTemp: input.filesystemRuntimeTempBase, capabilities: scope.agentRuntime.defs.capabilities({ defId: def.id }), mcpPath: path });
  if (!warm) return;
  const servers: Frame = path ? JSON.parse(await defaultReadMcpJsonFile({ path })).mcpServers : {};
  const { [JINI_MCP_SERVER_KEY]: bridge, ...personal } = servers;
  if (http && !bridge) throw new WarmLaunchError('The private tool configuration is missing. Reopen the chat and try again.', 'WARM_CHAT_CONFIG_MISSING');
  const config = JSON.stringify([invocation.command, warm.comparable, childEnv, input.cwd, input.nativeCapabilities,
    input.model, input.reasoning, input.extraAllowedDirs, input.readOnlyExtraDirs, input.permissionMode,
    input.filesystemAccess, input.subagentStartContext, overlay.systemPromptOverlay, Boolean(bridge), personal]);
  const paths = [input.filesystemTempDir, input.filesystemRuntimeTempBase, path];
  return { key, config: policyDigest({ config, paths }), invocation: { ...invocation, args: warm.args }, servers, setOwner: warm.setOwner };
}

type Launch = NonNullable<Awaited<ReturnType<typeof warmLaunch>>>;
type Binding = { input: AgentExecutorRunInput; launch: Launch; staged: StagedLaunch };
type BoundTurn = { child: ChildProcess; turn: WarmTurn };
type Admission = { scope: ExecutorScope; staged: StagedLaunch; spawn: (invocation: StagedLaunch['invocation']) => { child: ChildProcess; ready: Promise<void> } };

export function createWarmClaudeRegistry({ hold, persist, revoke, scheduler = createTimeoutScheduler({}), pool = createWarmClaudePool() }: WarmClaudeOptions) {
  const entries = new Map<string, Session>();
  let disposed = false;
  async function close({ chatId, principalId, idleOnly, shutdown }: {
    chatId?: string; principalId?: string; idleOnly?: boolean; shutdown?: boolean;
  }) {
    if (shutdown) disposed = true;
    await Promise.all([...entries.values()].filter(entry =>
      (!chatId || chatId === entry.chat.chatId) &&
      (!principalId || principalId === entry.chat.principalId) && (!idleOnly || !entry.active())).map(entry => entry.stop()));
  }

  async function tryReuse({ previous, input, launch, staged }: Binding & { previous: Session }) {
    if (previous.active()) throw new WarmLaunchError('Claude is still answering in this chat. Wait for it to finish and try again.');
    if (previous.compatible({ launch, input })) {
      const reused = await previous.bind({ input, launch, staged });
      if (reused) return reused;
      // A rejected server replacement is safe to retry only before sending any prompt.
    }
    await previous.stop();
  }

  async function acquire({ scope, staged, spawn }: Admission) {
    const { input } = staged.prepared.admitted;
    const chat = input.warmChat;
    if (!chat) return;
    const launch = await warmLaunch({ scope, staged, chat });
    if (!launch) {
      await close({ ...chat, idleOnly: true });
      return;
    }
    const previous = entries.get(launch.key);
    if (previous) {
      const reused = await tryReuse({ previous, input, launch, staged });
      if (reused) return reused;
    }
    if (disposed || entries.has(launch.key)) throw new WarmLaunchError('The chat changed during launch. Reopen it and send your message again.');
    const { key } = launch;
    const { startupTrace: _trace, ...sessionScope } = scope;
    const entry = new Session({ scope: sessionScope, chat, config: launch.config, scheduler, persist, pool, revoke, setOwner: launch.setOwner,
      forget: () => { entries.delete(key); pool.release(entry); } });
    entries.set(launch.key, entry);
    if (!await pool.reserve(entry)) {
      entries.delete(launch.key);
      await scope.lifecycle.emit({ runId: input.runId, input: { event: 'agent', data: { type: 'status',
        label: 'peer_unavailable', detail: 'All four Claude sessions are busy. This answer will disconnect when it finishes.' } } });
      return;
    }
    return startReserved({ entry, spawn, input, launch, staged });
  }

  async function startReserved({ entry, spawn, input, launch, staged }: Binding & { entry: Session; spawn: Admission['spawn'] }) {
    try {
      if (disposed || entries.get(launch.key) !== entry) throw new WarmLaunchError('Claude was closed. Reopen the chat to reconnect.');
      const { child, ready } = spawn(launch.invocation);
      entry.start({ child, runId: input.runId, release: hold() });
      await ready;
      return await entry.bind({ input, launch, staged });
    } catch (error) { await entry.stop(); throw error; }
  }
  return { acquire, close };
}

function warmGate({ setOwner }: Pick<Launch, 'setOwner'>) {
  let active = false;
  return (next: boolean) => {
    if (next === active) return;
    setOwner({ active: next });
    active = next;
  };
}

type SessionPorts = Pick<WarmClaudeOptions, 'persist'> & {
  scope: ExecutorScope; chat: Chat; config: string; setOwner: Launch['setOwner']; revoke: WarmClaudeOptions['revoke']; scheduler: SchedulerPort;
  pool: ReturnType<typeof createWarmClaudePool>; forget(): void;
};

// The pool keys LRU order by identity, so the session must be the very object it reserved.
class Session implements Slot {
  private readonly setOwner: ReturnType<typeof warmGate>;
  private child!: ChildProcess;
  private sessionId: string | undefined;
  private scratchKey: string | undefined;
  private release: (() => void) | undefined;
  private cancelTimer: (() => void) | undefined;
  private closing: Promise<void> | undefined;
  private settling: Promise<void> | undefined;
  private sink: Sink | undefined;
  private binding = true;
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
  private lastOwnerRun = '';
  private releaseIo: (() => void) | undefined;
  private abortEndpoint: (() => void) | undefined;
  private reply = '';
  private writes = Promise.resolve();
  private readonly seen = new Set<string>();
  private readonly decoder = new StringDecoder('utf8');
  private readonly scanner = createControlScanner({ feed: line => this.feed(line) });
  private parser: ReturnType<Session['idleParser']>;

  constructor(private readonly ports: SessionPorts) {
    this.setOwner = warmGate(ports);
    this.parser = this.idleParser();
  }

  get chat() { return this.ports.chat; }
  active() { return this.binding || !!this.sink; }
  idle() { return !this.active() && !this.peerTurn && !this.closing; }

  compatible({ launch, input }: Pick<Binding, 'launch' | 'input'>) {
    return !this.closing && launch.config === this.ports.config && !input.newSessionId
      && (!input.resumeSessionId || input.resumeSessionId === this.sessionId);
  }

  private touch() {
    this.cancelTimer?.();
    this.ports.pool.touch(this);
    if ((!this.binding || this.peerTurn) && !this.sink && !this.closing) {
      this.cancelTimer = this.ports.scheduler.schedule({ delayMs: 3_600_000, callback: () => { void this.stop(); } });
    }
  }

  private save({ event, answer }: { event: Peer; answer?: string }) {
    const runId = this.owner ? this.runId : this.lastOwnerRun || this.runId;
    const input = { ...event, runId, ...(answer ? { reply: answer } : {}) };
    this.writes = this.writes.then(() => this.ports.persist(input)).catch(() => {
      this.ports.scope.logger.warn({ message: 'The peer message could not be saved. Check the site connection and ask the sender to resend.' });
    });
  }

  private peer(event: Frame) {
    const { uuid, sender, text } = event;
    if (typeof uuid !== 'string' || typeof sender !== 'string' || typeof text !== 'string' || this.seen.has(uuid)) return;
    this.seen.add(uuid);
    if (this.seen.size > 2048) this.seen.delete(this.seen.values().next().value!);
    const message = { uuid, sender, text };
    this.save({ event: message });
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
    if (this.peerTurn && this.reply) this.save({ event: this.peerTurn, answer: this.reply });
    this.peerTurn = undefined;
    this.resolvePeer?.();
    this.resolvePeer = undefined;
    this.peerDone = undefined;
    this.reply = '';
    this.parser = this.idleParser();
    this.touch();
  }

  private send(frame: Frame) {
    this.child.stdin!.write(JSON.stringify(frame) + '\n', 'utf8');
  }

  private control(request: Frame) {
    return new Promise<ControlReply>(resolve => {
      const id = randomUUID();
      const cancel = this.ports.scheduler.schedule({ delayMs: 15_000, callback: () => this.pending?.settle({ ok: false, error: 'no answer within 15 s', errors: {} }) });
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

  private acceptReplay(frame: Frame) {
    const origin = frame.origin as Frame | undefined;
    if (origin?.kind === 'peer') {
      this.denied = true;
      this.setOwner(false);
      return true;
    }
    if (!this.sink || this.owner || frame.uuid !== this.ownerMessageId || (origin && origin.kind !== 'human')) return true;
    if (this.peerTurn) {
      this.sink.fail('A peer reply overlapped your request. Check the conversation before sending it again.');
      void this.stop();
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
    if (this.sink && !this.peerTurn && !this.owner) {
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
    if (current) this.ports.revoke?.({ runId: this.runId });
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
      .catch(() => { void this.stop(); }).finally(() => { this.settling = undefined; });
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
    this.closing ??= Promise.resolve().then(() => this.dispose(exited)).finally(() => {
      this.ports.forget();
      this.release?.();
    });
    return this.closing;
  }

  private canRetryWithFreshChild(reuse: boolean, input: AgentExecutorRunInput) {
    return reuse && !this.closing && !!input.resumeSessionId;
  }

  /**
   * Install the owner-turn hook once, then this turn's MCP servers. Only the engine's own server is
   * required: another server that fails to load is reported to the owner and left out.
   * @returns true when accepted, or the refusal to report (the caller may retry with a fresh child).
   */
  private async acceptPolicy({ servers }: Launch, runId: string): Promise<true | WarmLaunchError> {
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
      return new WarmLaunchError(`Claude Code could not load the "${JINI_MCP_SERVER_KEY}" tool server this chat needs: ${required}. Send your message again; if it keeps failing, report this message with your Claude Code version.`, 'WARM_CHAT_TOOL_SERVER_FAILED');
    }
    for (const [name, error] of Object.entries(optional)) {
      const detail = `The "${name}" tool server did not load, so its tools are not available in this chat: ${error}. Check that server's settings.`;
      this.ports.scope.logger.warn({ message: detail });
      await this.ports.scope.lifecycle.emit({ runId, input: { event: 'agent', data: { type: 'status', label: 'mcp_server_unavailable', detail } } });
    }
    return true;
  }

  private openTurn({ input, staged, reuse }: Pick<Binding, 'input' | 'staged'> & { reuse: boolean }): BoundTurn {
    if (this.closing || this.peerTurn) throw new WarmLaunchError('Claude is handling a peer reply. Send your message again when it finishes.', 'WARM_CHAT_PEER_ACTIVE');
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
      attach: value => { this.sink = value; this.binding = false; },
    } };
  }

  async bind({ input, launch, staged }: Binding): Promise<BoundTurn | undefined> {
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
        // A rejected server replacement is safe to retry only before sending any prompt.
        if (this.canRetryWithFreshChild(reuse, input)) {
          await this.stop();
          return;
        }
        throw policy;
      }
      if (this.peerDone) await this.peerDone;
      this.cancelTimer?.();
      return this.openTurn({ input, staged, reuse });
    } catch (error) { await this.stop(); throw error; }
    finally { unsubscribe(); }
  }
}
