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
export class WarmLaunchError extends Error {}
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

export function chatPeerIdentity({ cwd, chat, agentId }: { cwd: string; chat: Chat; agentId: string }) {
  const key = digest([cwd, chat.workspaceId, chat.principalId, chat.conversationId, agentId]);
  const prefix = (chat.siteName || 'chat').toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 30) || 'chat';
  return { key, name: prefix + '-' + key.slice(0, 10) };
}

/** Compare the actual command and policy, replacing only daemon-owned ephemeral paths.
 * Credentials stay out of both the registry and argv. */
async function warmLaunch({ scope, staged, chat }: { scope: ExecutorScope; staged: StagedLaunch; chat: Chat }) {
  const { prepared: { resources, admitted: { input, def, streamFormat, overlay }, lock, mcpBridge }, invocation, childEnv } = staged;
  const prepare = scope.agentRuntime.strategies.for({ def }).warmClaudeLaunch;
  if (!prepare || streamFormat !== 'claude-stream-json' || def.promptInputFormat !== 'stream-json'
    || invocation.windowsVerbatimArguments || resources.preparedClaudeConfigDir || resources.preparedRunHome
    || lock.hold || mcpBridge || scope.options.continuation || !input.filesystemRoot) return;
  const http = resources.preparedHttpMcp;
  const path = http?.mcpJsonPath;
  if (http && !path) return;
  const { key, name } = chatPeerIdentity({ cwd: input.cwd, chat, agentId: def.id });
  const warm = prepare({ command: invocation.command, argv: invocation.args, name,
    runtimeTemp: input.filesystemRuntimeTempBase, capabilities: scope.agentRuntime.defs.capabilities({ defId: def.id }), mcpPath: path });
  if (!warm) return;
  const servers: Frame = path ? JSON.parse(await defaultReadMcpJsonFile({ path })).mcpServers : {};
  const { [JINI_MCP_SERVER_KEY]: bridge, ...personal } = servers;
  if (http && !bridge) throw new WarmLaunchError('The private tool configuration is missing. Reopen the chat and try again.');
  let config = JSON.stringify([invocation.command, warm.comparable, childEnv, input.cwd, input.nativeCapabilities,
    input.model, input.reasoning, input.extraAllowedDirs, input.readOnlyExtraDirs, input.permissionMode,
    input.filesystemAccess, input.subagentStartContext, overlay.systemPromptOverlay, Boolean(bridge), personal]);
  for (const temp of [input.filesystemTempDir, input.filesystemRuntimeTempBase, path]) {
    if (!temp) continue;
    const alias = temp.startsWith('/private/var/') ? temp.slice('/private'.length) : temp;
    config = config.replaceAll(alias, '<private>');
  }
  return { key, config: digest(config), invocation: { ...invocation, args: warm.args }, servers, setOwner: warm.setOwner };
}

type Launch = NonNullable<Awaited<ReturnType<typeof warmLaunch>>>;
type Session = ReturnType<typeof createSession>;
type Admission = { scope: ExecutorScope; staged: StagedLaunch; spawn: (invocation: StagedLaunch['invocation']) => { child: ChildProcess; ready: Promise<void> } };

export function createWarmClaudeRegistry({ hold, persist, revoke, scheduler = createTimeoutScheduler({}), pool = createWarmClaudePool() }: WarmClaudeOptions) {
  const entries = new Map<string, Session>();
  let disposed = false;
  async function close({ conversationId, principalId, idleOnly, shutdown }: {
    conversationId?: string; principalId?: string; idleOnly?: boolean; shutdown?: boolean;
  }) {
    if (shutdown) disposed = true;
    await Promise.all([...entries.values()].filter(entry =>
      (!conversationId || conversationId === entry.chat.conversationId) &&
      (!principalId || principalId === entry.chat.principalId) && (!idleOnly || !entry.active())).map(entry => entry.stop()));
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
      if (previous.active()) throw new WarmLaunchError('Claude is still answering in this chat. Wait for it to finish and try again.');
      if (previous.compatible({ launch, input })) {
        const reused = await previous.bind({ input, launch, staged });
        if (reused) return reused;
        // A rejected server replacement is safe to retry only before sending any prompt.
      }
      await previous.stop();
    }
    if (disposed || entries.has(launch.key)) throw new WarmLaunchError('The chat changed during launch. Reopen it and send your message again.');
    const { key } = launch;
    const { startupTrace: _trace, ...sessionScope } = scope;
    const entry = createSession({ scope: sessionScope, chat, config: launch.config, scheduler, persist, pool, revoke, setOwner: launch.setOwner,
      forget: () => { entries.delete(key); pool.release(entry); } });
    entries.set(launch.key, entry);
    if (!await pool.reserve(entry)) {
      entries.delete(launch.key);
      await scope.lifecycle.emit({ runId: input.runId, input: { event: 'agent', data: { type: 'status',
        label: 'peer_unavailable', detail: 'All four Claude sessions are busy. This answer will disconnect when it finishes.' } } });
      return;
    }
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

function createSession({ scope, chat, config, setOwner: updateGate, scheduler, persist, pool, revoke, forget }: SessionPorts) {
  const setOwner = warmGate({ setOwner: updateGate });
  let child: ChildProcess;
  let sessionId: string | undefined;
  let scratchKey: string | undefined;
  let release: (() => void) | undefined;
  let cancelTimer: (() => void) | undefined;
  let closing: Promise<void> | undefined;
  let settling: Promise<void> | undefined;
  let sink: Sink | undefined;
  let binding = true;
  let initialized = false;
  let runId = '';
  let ownerMessageId = '';
  let owner = false;
  let denied = true;
  let pending: { id: string; settle(ok: boolean): void } | undefined;
  let peerTurn: Peer | undefined;
  let peerDone: Promise<void> | undefined;
  let resolvePeer: (() => void) | undefined;
  let lastOwnerRun = '';
  let releaseIo: (() => void) | undefined;
  let abortEndpoint: (() => void) | undefined;
  let reply = '';
  let writes = Promise.resolve();
  const seen = new Set<string>();
  const decoder = new StringDecoder('utf8');
  const scanner = createControlScanner({ feed });
  const slot = { idle: () => !binding && !sink && !peerTurn && !closing, stop };
  function touch() {
    cancelTimer?.();
    pool.touch(slot);
    if ((!binding || peerTurn) && !sink && !closing) cancelTimer = scheduler.schedule({ delayMs: 3_600_000, callback: () => { void stop(); } });
  }

  function save({ event, answer }: { event: Peer; answer?: string }) {
    const input = { ...event, runId: owner ? runId : lastOwnerRun || runId, ...(answer ? { reply: answer } : {}) };
    writes = writes.then(() => persist(input)).catch(() => {
      scope.logger.warn({ message: 'The peer message could not be saved. Check the site connection and ask the sender to resend.' });
    });
  }
  function peer(event: Frame) {
    const { uuid, sender, text } = event;
    if (typeof uuid !== 'string' || typeof sender !== 'string' || typeof text !== 'string' || seen.has(uuid)) return;
    seen.add(uuid);
    if (seen.size > 2048) seen.delete(seen.values().next().value!);
    const message = { uuid, sender, text };
    save({ event: message });
    if (!owner) {
      peerTurn = message;
      peerDone ??= new Promise<void>(resolve => { resolvePeer = resolve; });
    }
    touch();
  }

  function idleParser() {
    return scope.agentRuntime.streams.claude({ onEvent: event => {
      if (event.type === 'peer_message') peer(event);
      if (peerTurn && event.type === 'text_delta' && typeof event.delta === 'string') reply += event.delta;
    } });
  }
  let idle = idleParser();
  function finishPeer() {
    idle.flush();
    if (peerTurn && reply) save({ event: peerTurn, answer: reply });
    peerTurn = undefined;
    resolvePeer?.();
    resolvePeer = undefined;
    peerDone = undefined;
    reply = '';
    idle = idleParser();
    touch();
  }

  function send(frame: Frame) {
    child.stdin!.write(JSON.stringify(frame) + '\n', 'utf8');
  }
  function control(request: Frame) {
    return new Promise<boolean>(resolve => {
      const id = randomUUID();
      const cancel = scheduler.schedule({ delayMs: 15_000, callback: () => pending?.settle(false) });
      pending = { id, settle(ok) { pending = undefined; cancel(); resolve(ok); } };
      send({ type: 'control_request', request_id: id, request });
    });
  }

  // PreToolUse runs before native, personal and delegated tools, including bypass mode.
  // Only a replay of our fresh owner UUID opens it. A peer never acquires the next run's grant.
  function handleControl(frame: Frame) {
    const response = frame.response as Frame | undefined;
    if (frame.type === 'control_response' && pending && response && response.request_id === pending.id) {
      const body = response.response as Frame | undefined;
      pending.settle(response.subtype === 'success' && !Object.keys(body?.errors ?? {}).length);
    }
    if (frame.type !== 'control_request') return;
    const request = frame.request as Frame | undefined;
    const allowed = owner && !denied && !!sink && !closing;
    const reason = 'Tools are disabled for peer messages. Ask the chat owner to send a new request.';
    const result = request?.subtype === 'hook_callback' && request.callback_id === 'owner-turn'
      ? allowed ? {} : { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }
      : { behavior: 'deny', message: reason };
    send({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id, response: result } });
  }

  function feed(line: string) {
    let frame: Frame;
    try { frame = JSON.parse(line); } catch { return; }
    if (!frame || closing) return;
    if (frame.type === 'control_response' || frame.type === 'control_request') { handleControl(frame); return; }
    const replay = frame.type === 'user';
    if (replay && (frame.origin as Frame | undefined)?.kind === 'peer') {
      denied = true;
      setOwner(false);
    } else if (sink && !owner && replay && frame.uuid === ownerMessageId && (!frame.origin || (frame.origin as Frame).kind === 'human')) {
      if (peerTurn) {
        sink.fail('A peer reply overlapped your request. Check the conversation before sending it again.');
        void stop();
        return;
      }
      setOwner(true);
      lastOwnerRun = runId;
      owner = true;
      denied = false;
    }
    if (typeof frame.session_id === 'string' && frame.session_id) sessionId = frame.session_id;
    if (sink && (owner || (frame.type === 'system' && !peerTurn))) {
      failed ||= frame.type === 'result' && frame.is_error === true;
      sink.stdout(line + '\n');
    } else {
      idle.feed({ chunk: line + '\n' });
      if (frame.type === 'result') {
        if (sink && !peerTurn && !owner) {
          sink.fail('Claude did not acknowledge this message. Reconnect the chat before trying again.');
          void stop();
        }
        if (!reply && typeof frame.result === 'string') reply = frame.result;
        finishPeer();
      }
    }
  }
  let failed = false;
  const stdout = (data: Buffer | string) => {
    try { scanner.scanControlLines(typeof data === 'string' ? data : decoder.write(data)); }
    catch {
      sink?.fail('Claude sent an unreadable response or lost its private folder. Reopen the chat to reconnect.');
      void stop();
    }
  };
  const stderr = (data: Buffer) => sink?.stderr(data);
  function start(input: { child: ChildProcess; runId: string; release(): void }) {
    child = input.child;
    runId = input.runId;
    release = input.release;
    releaseIo = observeChildIo({ child, runId, reportIo: bindChildIoReporter({ logger: scope.logger, reporter: scope.options.reporter }) });
    child.stdout?.on('data', stdout);
    child.stderr?.on('data', stderr);
    child.once('close', exitedListener);
    const temps = scope.filesystemTemps.get(runId);
    if (temps) {
      scratchKey = randomUUID();
      scope.filesystemTemps.set(scratchKey, temps);
      scope.filesystemTemps.delete(runId);
    }
  }
  function takeSink() {
    const current = sink;
    sink = undefined;
    abortEndpoint?.();
    abortEndpoint = undefined;
    if (current) revoke?.({ runId });
    denied = true;
    owner = false;
    scope.liveRunInputs.delete(runId);
    scope.liveRunRelays.delete(runId);
    return current;
  }
  function complete() {
    setOwner(false);
    const current = takeSink();
    if (!current) return;
    touch();
    settling = current.finish(failed ? 1 : 0, null).catch(() => { void stop(); }).finally(() => { settling = undefined; });
  }
  function exitedListener() {
    try {
      scanner.scanControlLines(decoder.end());
      scanner.flushControlTail();
    } catch {
      scope.logger.warn({ message: 'Claude exited with an unreadable last message. Check the chat before retrying.' });
    } finally { void stop(true); }
  }
  async function dispose(exited: boolean) {
    cancelTimer?.();
    pending?.settle(false);
    const current = takeSink();
    if (child) {
      try { setOwner(false); } catch {
        scope.logger.warn({ message: 'Claude’s tool gate did not close. Stopping the process and removing its private folder.' });
      }
      child.off('close', exitedListener);
      child.stdout?.off('data', stdout);
      child.stderr?.off('data', stderr);
      if (!exited) {
        child.stdin?.end();
        await terminateChildTreeBestEffort({ deps: scope.processTree, child, runId, phase: 'cancel', onCleanupFailure: scope.onCleanupFailure });
      }
    }
    releaseIo?.();
    if (current) {
      if (exited) current.fail('Claude Code stopped unexpectedly. Your conversation is saved. Send another message to reconnect.');
      await current.finish(1, null).catch(() => scope.logger.warn({ message: 'Claude stopped before the answer could be saved. Reopen the chat to retry.' }));
    }
    if (peerTurn) finishPeer();
    await settling;
    await writes;
    if (scratchKey) await scope.cleanupFilesystemTemp({ runId: scratchKey });
  }
  function stop(exited = false) {
    closing ??= Promise.resolve().then(() => dispose(exited)).finally(() => { forget(); release?.(); });
    return closing;
  }
  async function bind({ input, launch, staged }: { input: AgentExecutorRunInput; launch: Launch; staged: StagedLaunch }) {
    binding = true;
    const reuse = initialized;
    runId = input.runId;
    ownerMessageId = randomUUID();
    failed = false;
    const unsubscribe = scope.lifecycle.onCancelRequested({ runId, listener: () => { void stop(); } });
    try {
      if (settling) await settling;
      if (peerDone) await peerDone;
      cancelTimer?.();
      if (!initialized && !closing) {
        initialized = await control({ subtype: 'initialize', hooks: { PreToolUse: [{ hookCallbackIds: ['owner-turn'] }] } });
      }
      if (!initialized || closing || (Object.keys(launch.servers).length &&
        !await control({ subtype: 'mcp_set_servers', servers: launch.servers }))) {
        if (reuse && !closing && input.resumeSessionId) {
          await stop();
          return;
        }
        throw new WarmLaunchError('Claude did not accept the tool policy. Update Claude Code and send your message again.');
      }
      if (peerDone) await peerDone;
      cancelTimer?.();
      if (closing || peerTurn) throw new WarmLaunchError('Claude is handling a peer reply. Send your message again when it finishes.');
      sessionId ??= input.resumeSessionId ?? input.newSessionId ?? undefined;
      const http = staged.prepared.resources.preparedHttpMcp;
      // Stop accepting calls synchronously at the result boundary. The normal staged
      // cleanup awaits this same close promise before publishing the terminal event.
      if (http) abortEndpoint = () => {
        void http.cleanup().catch(() => scope.logger.warn({ message: 'The tool connection did not close cleanly. Restart the site daemon.' }));
      };
      const turn: WarmTurn = { ownerMessageId, sessionId: reuse ? sessionId : undefined, complete, peer, stop,
        attach(value) { sink = value; binding = false; } };
      return { child, turn };
    } catch (error) { await stop(); throw error; }
    finally { unsubscribe(); }
  }
  // The pool keys LRU order by identity, so the session must be the very object it reserved.
  return Object.assign(slot, { chat, start, bind, active: () => binding || !!sink,
    compatible: ({ launch, input }: { launch: Launch; input: AgentExecutorRunInput }) =>
      !closing && launch.config === config && !input.newSessionId && (!input.resumeSessionId || input.resumeSessionId === sessionId) });
}
