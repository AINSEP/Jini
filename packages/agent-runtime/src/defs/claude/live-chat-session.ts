import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { askPersonalToolApproval, PERSONAL_TOOL_APPROVAL_TIMEOUT_MS, type PersonalToolBinding, type PersonalToolContext, type PersonalToolDecision } from '@jini-ai/core';
import { deleteTurn, type NativeDeleteTurn } from '../../native-delete-turn.js';
import { deleteRequest, observeDeletes } from './delete-hook.js';
import { BrowserApprovals } from './browser-approval.js';
import { personalHookCall, resolveHookCall, toolHints, type PersonalHookCall, type ToolHints } from './personal-tool-hook.js';
import type { BoundLiveTurn as RuntimeBoundLiveTurn, Frame, LiveBinding, LiveChatLaunchError, LiveTurnSink as RuntimeLiveTurnSink, RuntimeLiveSession, RuntimeLiveSessionPorts } from '@jini-ai/core/contracts/agents/live-chat-session';

type LivePlatform = { child: ChildProcess; stderr: Buffer; signal: NodeJS.Signals };
type BoundLiveTurn = RuntimeBoundLiveTurn<LivePlatform>;
type LiveTurnSink = RuntimeLiveTurnSink<LivePlatform>;
type LiveSession = RuntimeLiveSession<LivePlatform>;
type LiveSessionPorts = RuntimeLiveSessionPorts<LivePlatform>;

type Peer = { id: string; uuid: string; sender: string; text: string };

/** One control request's outcome: a reply or a locally expired deadline. */
type ControlReply = { ok: boolean; timeoutMs?: number; error?: string; errors: Record<string, string>; body?: Frame | undefined };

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

function serverErrors(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object') return {};
  return Object.fromEntries(Object.entries(value).map(([name, error]) => [name, typeof error === 'string' ? error : JSON.stringify(error)]));
}

const CONTROL_TIMEOUT_MS = 15_000;
// Starting tool servers can take longer than a status request under load.
const SETUP_TIMEOUT_MS = 120_000;
/** How long an owner turn waits for an interrupted peer turn to end before the process is replaced. */
const PEER_INTERRUPT_BARRIER_MS = 2_000;
const IDLE_SHUTDOWN_GRACE_MS = 250;
/** Past the approval wait, so the adapter has always answered before Claude gives up on its hook. */
const APPROVAL_HOOK_TIMEOUT_SECONDS = (PERSONAL_TOOL_APPROVAL_TIMEOUT_MS + 60_000) / 1_000;
const PEER_TOOLS_REFUSAL = 'Tools are disabled for peer messages. Ask the chat owner to send a new request.';

function ownerGate({ setOwner }: Pick<LiveSessionPorts, 'setOwner'>) {
  let active = false;
  return (next: boolean) => {
    if (next === active) return;
    setOwner({ active: next });
    active = next;
  };
}

/** Claude Code's stream-json control protocol: one process per chat, tools gated to owner turns. */
export function createClaudeLiveSession(ports: LiveSessionPorts): LiveSession {
  return new ClaudeStreamJsonSession(ports);
}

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
  private readonly pending = new Map<string, (reply: ControlReply) => void>();
  private deletes: NativeDeleteTurn | undefined;
  private browser: BrowserApprovals | undefined;
  private personal: PersonalToolBinding | undefined;
  /** Hook requests waiting on a person, by request id. */
  private readonly asking = new Map<string, AbortController>();
  private status: Promise<Frame | undefined> | undefined;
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
  private readonly scanner: ReturnType<LiveSessionPorts['scanControl']>;
  private parser: ReturnType<ClaudeStreamJsonSession['idleParser']>;

  constructor(private readonly ports: LiveSessionPorts) {
    this.setOwner = ownerGate(ports);
    this.scanner = ports.scanControl({ feed: line => this.feed(line) });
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
      this.ports.warn({ message: 'The peer message could not be saved. Check the site connection and ask the sender to resend.' });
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
    return this.ports.streams.claude({ onEvent: event => {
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

  private control(request: Frame, timeoutMs = CONTROL_TIMEOUT_MS) {
    return new Promise<ControlReply>(resolve => {
      const id = randomUUID();
      const cancel = this.ports.live.scheduler.schedule({ delayMs: timeoutMs, callback: () => this.pending.get(id)?.({ ok: false, timeoutMs, errors: {} }) });
      this.pending.set(id, reply => { this.pending.delete(id); cancel(); resolve(reply); });
      this.send({ type: 'control_request', request_id: id, request });
    });
  }

  private settleControl(frame: Frame) {
    const response = frame.response as Frame | undefined;
    const settle = response && this.pending.get(response.request_id as string);
    if (!response || !settle) return;
    const body = response.response as Frame | undefined;
    const error = typeof response.error === 'string' ? response.error : undefined;
    settle({ ok: response.subtype === 'success', ...(error ? { error } : {}), errors: serverErrors(body?.errors), body });
  }

  private toolsOpen() {
    return this.owner && !this.denied && !!this.sink && !this.closing;
  }

  private respond(requestId: unknown, response: Frame) {
    this.send({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
  }

  private hookResult(refusal: string | undefined): Frame {
    return refusal ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: refusal } } : {};
  }

  // PreToolUse runs before native, personal and delegated tools, including bypass mode.
  // Only a replay of our fresh owner UUID opens it. A peer never acquires the next run's grant.
  private handleControl(frame: Frame) {
    const request = frame.request as Frame | undefined;
    const allowed = this.toolsOpen();
    if (request?.subtype !== 'hook_callback' || request.callback_id !== 'owner-turn') {
      return this.respond(frame.request_id, { behavior: 'deny', message: PEER_TOOLS_REFUSAL });
    }
    if (!allowed) return this.respond(frame.request_id, this.hookResult(PEER_TOOLS_REFUSAL));
    this.handleOwnerHook(request, frame.request_id);
  }

  private handleOwnerHook(request: Frame, requestId: unknown) {
    const { deletes, personal: binding } = this;
    if (!deletes && !binding) return this.respond(requestId, {});
    // An approval answers one request, so a request without an id cannot be approved.
    if (typeof requestId !== 'string' || requestId === '') return this.respond(requestId, this.hookResult(PEER_TOOLS_REFUSAL));
    if (deletes && this.askDelete(request, requestId, deletes)) return;
    const call = binding && personalHookCall({ request, requestId, hostServerName: this.ports.requiredServerName });
    if (call && binding) return void this.holdHook(requestId,
      (signal, finish) => this.askPersonal(signal, call, binding, finish));
    this.respond(requestId, {});
  }

  /** @returns true when the call is a native delete, which now waits on its card. */
  private askDelete(request: Frame, requestId: string, deletes: NativeDeleteTurn): boolean {
    const native = deleteRequest(request, deletes);
    if (native) void this.holdHook(requestId, (signal, finish) => deletes.decide(native.id, native.operation, signal).then(finish));
    return native !== undefined;
  }

  private async holdHook(requestId: string, ask: (signal: AbortSignal, finish: (refusal?: string) => void) => Promise<void>) {
    const turn = new AbortController();
    this.asking.set(requestId, turn);
    let answered = false;
    const finish = (refusal?: string) => {
      if (answered) return;
      answered = true;
      if (this.asking.get(requestId) === turn) this.asking.delete(requestId);
      if (this.closing) return;
      // A late yes must not run a tool in a turn that has since ended or been handed to a peer.
      const stillOpen = !turn.signal.aborted && this.toolsOpen();
      this.respond(requestId, this.hookResult(stillOpen ? refusal : PEER_TOOLS_REFUSAL));
    };
    await ask(turn.signal, finish).catch(() => finish('Tool approval unavailable.'));
  }

  /** Read once per turn. Without it a call is still judged by its name and input. */
  private readStatus(): Promise<Frame | undefined> {
    return this.status ??= this.control({ subtype: 'mcp_status' }).then(reply => reply.body);
  }

  private async askPersonal(signal: AbortSignal, hooked: PersonalHookCall, binding: PersonalToolBinding, finish: (refusal?: string) => void) {
    const { principalId, chatId } = this.ports.chat;
    const context = { conversationId: chatId, principalId, turnId: this.runId, signal };
    const release = (decision: PersonalToolDecision) => finish(decision.approved ? undefined : decision.reason);
    if (this.browser && hooked.serverName === 'claude-in-chrome') {
      await this.browser.decide(hooked, binding, context, release);
    } else {
      release(await this.personalDecision(hooked, binding, context));
    }
  }

  private async personalDecision(hooked: PersonalHookCall, binding: PersonalToolBinding, context: PersonalToolContext) {
    const body = await this.readStatus();
    const resolved = resolveHookCall({ call: hooked, body, hostServerName: this.ports.requiredServerName });
    return resolved ? this.decide(resolved, binding, context, toolHints({ body })) : { approved: true as const };
  }

  private decide({ toolId, ...call }: PersonalHookCall, { approval, preapproved }: PersonalToolBinding,
    context: PersonalToolContext, hints: ToolHints) {
    return askPersonalToolApproval({ port: approval, call: { ...call, ...hints.get(toolId) }, context: {
      ...context,
      ...(preapproved ? { preapproved: () => preapproved({ executionId: call.callId, toolId, input: call.input }) } : {}),
    } });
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

  /** Handles the frames that steer the session. Any other frame is chat output and returns false. */
  private acceptControl(frame: Frame): boolean {
    switch (frame.type) {
      case 'control_response': this.settleControl(frame); return true;
      case 'control_request': this.handleControl(frame); return true;
      case 'control_cancel_request': this.asking.get(String(frame.request_id))?.abort(); return true;
      default: return false;
    }
  }

  private feed(line: string) {
    let frame: Frame;
    try { frame = JSON.parse(line); } catch { return; }
    if (!frame || this.closing || this.acceptControl(frame)) return;
    if (frame.type === 'user' && !this.acceptReplay(frame)) return;
    if (typeof frame.session_id === 'string' && frame.session_id) this.sessionId = frame.session_id;
    this.route(frame, line + '\n');
  }

  /** Let the approval ports read the calls and results the owner's turn announces. */
  private observeApprovals(frame: Frame) {
    this.browser?.observe(frame);
    if (this.deletes && frame.type === 'assistant') observeDeletes(frame, this.deletes);
  }

  private route(frame: Frame, chunk: string) {
    if (this.sink && (this.owner || (frame.type === 'system' && !this.peerTurn))) {
      this.observeApprovals(frame);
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
    this.child = child;
    this.runId = runId;
    this.release = release;
    this.releaseIo = this.ports.observeChild({ child, runId });
    child.stdout?.on('data', this.stdout);
    child.stderr?.on('data', this.stderr);
    child.once('close', this.exitedListener);
    this.scratchKey = this.ports.adoptScratch({ runId });
  }

  private takeSink() {
    const current = this.sink;
    this.sink = undefined;
    this.abortEndpoint?.();
    this.abortEndpoint = undefined;
    if (current) this.ports.live.revoke?.({ runId: this.runId });
    this.denied = true;
    this.owner = false;
    for (const turn of this.asking.values()) turn.abort();
    this.asking.clear();
    this.deletes?.end();
    this.ports.clearRun({ runId: this.runId });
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
      this.ports.warn({ message: 'Claude exited with an unreadable last message. Check the chat before retrying.' });
    } finally { void this.stop(true); }
  };

  private async detachChild(exited: boolean, idle: boolean) {
    const { child, runId } = this;
    try { this.setOwner(false); } catch {
      this.ports.warn({ message: 'Claude’s tool gate did not close. Stopping the process and removing its private folder.' });
    }
    child.off('close', this.exitedListener);
    child.stdout?.off('data', this.stdout);
    child.stderr?.off('data', this.stderr);
    if (!exited) {
      // Idle sessions can flush on EOF. Bound the wait so an unresponsive child still gets stopped.
      const closed = idle && child.exitCode === null && child.signalCode === null
        ? once(child, 'close', { signal: AbortSignal.timeout(IDLE_SHUTDOWN_GRACE_MS) }).catch(() => undefined)
        : undefined;
      child.stdin?.end();
      await closed;
      await this.ports.terminateChild({ child, runId });
    }
  }

  private async dispose(exited: boolean) {
    this.cancelTimer?.();
    this.barrier?.cancel();
    this.barrier = undefined;
    for (const settle of this.pending.values()) settle({ ok: false, error: 'the chat closed', errors: {} });
    const current = this.takeSink();
    if (this.child) await this.detachChild(exited, current === undefined);
    this.releaseIo?.();
    if (current) {
      if (exited) current.fail('Claude Code stopped unexpectedly. Your conversation is saved. Send another message to reconnect.');
      await current.finish(1, null).catch(() => this.ports.warn({ message: 'Claude stopped before the answer could be saved. Reopen the chat to retry.' }));
    }
    if (this.peerTurn) this.finishPeer();
    await this.settling;
    await this.writes;
    if (this.scratchKey) await this.ports.cleanupScratch({ runId: this.scratchKey });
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

  private canRetryWithFreshChild(reuse: boolean, input: LiveBinding['input']) {
    return reuse && !this.closing && !!input.resumeSessionId;
  }

  private controlFailure(what: string, reply: ControlReply): LiveChatLaunchError {
    if (reply.timeoutMs !== undefined) {
      return this.ports.launchError(
        `Claude Code timed out setting up ${what} for this chat: no reply within ${reply.timeoutMs / 1_000} seconds. If your machine is busy, try again when it has less work running.`,
        'LIVE_CHAT_CONTROL_TIMEOUT',
      );
    }
    return this.ports.launchError(`Claude Code refused ${what} for this chat: ${reply.error ?? 'no reason given'}. Send your message again; if it keeps failing, report this message with your Claude Code version.`, 'LIVE_CHAT_CONTROL_REFUSED');
  }

  /** @returns the refusal to report, or `undefined` once this session has the owner-turn hook. */
  private async installOwnerTurnHook(): Promise<LiveChatLaunchError | undefined> {
    if (!this.initialized && !this.closing) {
      const timeout = this.personal || this.deletes ? { timeout: APPROVAL_HOOK_TIMEOUT_SECONDS } : {};
      const reply = await this.control({ subtype: 'initialize', hooks: { PreToolUse: [{ hookCallbackIds: ['owner-turn'], ...timeout }] } }, SETUP_TIMEOUT_MS);
      this.initialized = reply.ok;
      if (!reply.ok) return this.controlFailure('the permission hook', reply);
    }
    if (this.initialized && !this.closing) return undefined;
    return this.controlFailure('the permission hook', { ok: false, error: 'the chat closed', errors: {} });
  }

  /**
   * Install the owner-turn hook once, then replace the tool servers. Only the engine's own server is
   * required: another server that fails to load is reported to the owner and left out.
   * @returns true when accepted, or the refusal to report (the caller may retry with a fresh child).
   */
  private async acceptPolicy({ servers }: LiveBinding['launch'], runId: string): Promise<true | LiveChatLaunchError> {
    const hookRefusal = await this.installOwnerTurnHook();
    if (hookRefusal) return hookRefusal;
    if (!Object.keys(servers).length) return true;
    const reply = await this.control({ subtype: 'mcp_set_servers', servers: normalizeMcpServers(servers) }, SETUP_TIMEOUT_MS);
    if (!reply.ok) return this.controlFailure('the tool servers', reply);
    const { [this.ports.requiredServerName]: required, ...optional } = reply.errors;
    if (required !== undefined) {
      return this.ports.launchError(`Claude Code could not load the "${this.ports.requiredServerName}" tool server this chat needs: ${required}. Send your message again; if it keeps failing, report this message with your Claude Code version.`, 'LIVE_CHAT_TOOL_SERVER_FAILED');
    }
    for (const [name, error] of Object.entries(optional)) {
      const detail = `The "${name}" tool server did not load, so its tools are not available in this chat: ${error}. Check that server's settings.`;
      this.ports.warn({ message: detail });
      await this.ports.reportUnavailableServer({ runId, detail });
    }
    return true;
  }

  private openTurn({ input, staged, reuse }: Pick<LiveBinding, 'input' | 'staged'> & { reuse: boolean }): BoundLiveTurn {
    if (this.closing || this.peerTurn) throw this.ports.launchError('Claude is handling a peer reply. Send your message again when it finishes.', 'LIVE_CHAT_PEER_ACTIVE');
    this.sessionId ??= input.resumeSessionId ?? input.newSessionId ?? undefined;
    const closeToolConnection = staged.closeToolConnection;
    // Stop accepting calls synchronously at the result boundary. The normal staged
    // cleanup awaits this same close promise before publishing the terminal event.
    if (closeToolConnection) this.abortEndpoint = () => {
      void closeToolConnection().catch(() => this.ports.warn({ message: 'The tool connection did not close cleanly. Restart the site daemon.' }));
    };
    return { child: this.child, turn: {
      ownerMessageId: this.ownerMessageId, sessionId: reuse ? this.sessionId : undefined,
      ...(this.personal ? { personalToolApproval: 'supported' as const } : {}),
      complete: () => this.complete(), peer: event => this.peer(event), stop: () => this.stop(),
      attach: value => { this.sink = value; this.binding = false; this.claimed = false; },
    } };
  }

  /**
   * The registry queues owner turns so only one binds at a time. A second bind would take over the
   * first turn's run id, owner message and control slot, so refuse it rather than corrupt the first.
   */
  private claim() {
    if (this.claimed || this.sink) throw this.ports.launchError('Claude is already answering in this chat. Send your message again when it finishes.', 'LIVE_CHAT_BUSY');
    this.claimed = true;
  }

  async bind({ input, launch, staged }: LiveBinding): Promise<BoundLiveTurn | undefined> {
    this.claim();
    this.binding = true;
    const reuse = this.initialized;
    this.runId = input.runId;
    this.ownerMessageId = randomUUID();
    this.failed = false;
    this.personal = staged.personalTools;
    this.deletes = deleteTurn(input, staged);
    this.browser = launch.invocation.args.includes('--chrome') ? new BrowserApprovals() : undefined;
    this.status = undefined;
    const unsubscribe = this.ports.onCancelRequested({ runId: this.runId, listener: () => { void this.stop(); } });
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
