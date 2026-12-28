import type { PluginChannelService } from './channel-services.js';

type Scope = Readonly<{ workspaceId: string; connectionId: string }>;
type Peer = Readonly<{ chatId: string; userId: string }>;
type Delivery = Readonly<{ peer: Peer; text: string; context?: string }>;
type Message = Peer & { text: string; event?: { id: string }; id?: string };
type Update = { cursor: number; message?: Message };
type Batch = { updates: Update[]; problem?: boolean };
type Webhook = { method: 'GET' | 'POST'; query?: string; signature?: string; body?: string };
type WebhookResult = { status: number; body?: string; messages?: Message[]; receipts?: unknown[] };
type ChannelAdapter = {
  inspect(input: Record<string, never>, signal?: AbortSignal): Promise<{ id: string; label: string }>;
  deliver(input: Delivery, signal?: AbortSignal): Promise<unknown>;
  receive?(input: { cursor?: number }, signal?: AbortSignal): Promise<Batch>;
  webhook?(input: Webhook): Promise<WebhookResult>;
  close?(): void;
};

export interface ChannelTaskPorts {
  readCredential(input: Scope): Promise<string>;
  isPaired(input: Scope & { peer: Peer }, signal: AbortSignal): Promise<boolean>;
  approveDelivery(input: Scope & { input: Delivery; signal?: AbortSignal }): Promise<boolean>;
  /**
   * Resolve the paired principal and start the host's normal run with this idempotency key.
   * Resolve only after durably accepting the task (or finding it already accepted).
   */
  startTask(input: Scope & { peer: Peer; prompt: string; idempotencyKey: string }, signal: AbortSignal): Promise<void>;
  /** The host may route other paired text through its normal chat entry point. */
  onMessage?(input: Scope & { peer: Peer; text: string; idempotencyKey: string }, signal: AbortSignal): Promise<void>;
}

function validAdapter(value: unknown): value is ChannelAdapter {
  if (typeof value !== 'object' || value === null) return false;
  const adapter = value as Partial<ChannelAdapter>;
  return typeof adapter.inspect === 'function' && typeof adapter.deliver === 'function' &&
    (typeof adapter.receive === 'function' || typeof adapter.webhook === 'function');
}

function textMessage(message: Message | undefined): message is Message {
  return !!message && !!message.chatId && !!message.userId &&
    typeof message.text === 'string' && !!message.text.trim();
}

function taskRequest(message: Message, prefix: string): string | undefined {
  if (!message.text.startsWith(prefix)) return undefined;
  const remainder = message.text.slice(prefix.length);
  // Exact command boundary keeps ordinary messages and similarly named commands out of the run queue.
  if (!/^\s/.test(remainder)) return undefined;
  return remainder.trim();
}

function bindDispatch({ scope, ports, prefix }: { scope: Scope; ports: ChannelTaskPorts; prefix: string }) {
  return async (message: Message | undefined, eventId: string, signal: AbortSignal) => {
    // Some providers send an empty-text item for voice messages or acknowledgement cursors.
    if (!textMessage(message)) return;
    const task = taskRequest(message, prefix);
    // A host can opt into ordinary chat independently of task commands.
    if (!task && !ports.onMessage) return;
    const peer = Object.freeze({ chatId: message.chatId, userId: message.userId });
    if (!await ports.isPaired({ ...scope, peer }, signal)) return;
    signal.throwIfAborted();
    const idempotencyKey = JSON.stringify([scope.workspaceId, scope.connectionId, peer.chatId, eventId]);
    if (task) await ports.startTask({ ...scope, peer, prompt: task, idempotencyKey }, signal);
    else await ports.onMessage?.({ ...scope, peer, text: message.text, idempotencyKey }, signal);
  };
}

async function dispatchBatch({ batch, cursor, signal, dispatch }: {
  batch: Batch; cursor?: number | undefined; signal: AbortSignal; dispatch: ReturnType<typeof bindDispatch>;
}) {
  let acknowledged = cursor;
  for (const update of batch.updates) {
    signal.throwIfAborted();
    // A repeated or backward cursor must not rewind provider acknowledgement.
    if (!Number.isSafeInteger(update.cursor) || update.cursor <= (acknowledged ?? -1)) continue;
    await dispatch(update.message, update.message?.event?.id ?? String(update.cursor), signal);
    acknowledged = update.cursor;
  }
  return { cursor: acknowledged, problem: batch.problem ?? false };
}

/** Bind one installed channel to the workspace's paired peers and normal task entry point. */
export async function bindChannelTasks({ service, scope: requiredScope, ports }: {
  service: PluginChannelService; scope: Scope; ports: ChannelTaskPorts;
}, { taskPrefix = '/task', adapterOptions }: { taskPrefix?: string; adapterOptions?: unknown } = {}) {
  const scope = Object.freeze({ ...requiredScope });
  if (!/^\/[a-z][a-z0-9_-]*$/i.test(taskPrefix)) throw new Error('Use a slash command for the channel task prefix.');
  const lifetime = new AbortController();
  const callSignal = (signal?: AbortSignal) => signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
  const adapter = await service.bind({
    readCredential: () => ports.readCredential(scope),
    approveDelivery: (request: { input: Delivery; signal?: AbortSignal }) => ports.approveDelivery({ ...request, ...scope }),
  }, adapterOptions);
  if (!validAdapter(adapter)) throw new Error('The plugin did not bind a messaging channel.');
  const dispatch = bindDispatch({ scope, ports, prefix: taskPrefix });
  return channelOperations({ adapter, lifetime, callSignal, dispatch, scope, ports });
}

function channelOperations({ adapter, lifetime, callSignal, dispatch, scope, ports }: {
  adapter: ChannelAdapter; lifetime: AbortController; callSignal: (signal?: AbortSignal) => AbortSignal;
  dispatch: ReturnType<typeof bindDispatch>; scope: Scope; ports: ChannelTaskPorts;
}) {
  return {
    inspect: async (signal?: AbortSignal) => {
      const active = callSignal(signal);
      active.throwIfAborted();
      return adapter.inspect({}, active);
    },
    async deliver(input: Delivery, signal?: AbortSignal) {
      const active = callSignal(signal);
      active.throwIfAborted();
      const exact = Object.freeze({ ...input, peer: Object.freeze({ ...input.peer }) });
      // Approval remains in each provider adapter and is reached only for a scoped, paired peer.
      if (!await ports.isPaired({ ...scope, peer: exact.peer }, active)) return { kind: 'permanent-failure' };
      active.throwIfAborted();
      return adapter.deliver(exact, active);
    },
    async poll(input: { cursor?: number }, signal?: AbortSignal) {
      const active = callSignal(signal);
      active.throwIfAborted();
      if (!adapter.receive) throw new Error('This channel is fed by a webhook.');
      const batch = await adapter.receive(input, active);
      return dispatchBatch({ batch, ...input, signal: active, dispatch });
    },
    async webhook(input: Webhook, signal?: AbortSignal) {
      const active = callSignal(signal);
      active.throwIfAborted();
      if (!adapter.webhook) throw new Error('This channel receives messages by polling.');
      const result = await adapter.webhook(input);
      // A provider's authentication and account checks run before any message is accepted.
      if (result.status === 200) await dispatchWebhook(result.messages ?? [], active, dispatch);
      return result;
    },
    close() {
      lifetime.abort();
      adapter.close?.();
    },
  };
}

async function dispatchWebhook(messages: Message[], signal: AbortSignal, dispatch: ReturnType<typeof bindDispatch>) {
  for (const message of messages) {
    signal.throwIfAborted();
    // Provider retries must carry the same stable message ID.
    if (message.id) await dispatch(message, message.id, signal);
  }
}
