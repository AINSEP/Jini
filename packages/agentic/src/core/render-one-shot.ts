/** Internal one-shot render implementation, kept separate so its behavior can be tested locally. */
import { sanitizeUntrustedText } from '@jini-ai/core/text';
import type { SurfaceEmitter, SurfaceExchange, SurfaceExchangeStore, SurfaceMessage } from '@jini-ai/core';
import type {
  createLabCatalog, parseAgentToRendererMessage, AgentToRendererMessage,
  A2UI_RENDER_RECEIPT_ACTION, A2UI_RENDER_RECEIPT_PROPERTY,
} from '@jini-ai/protocol/a2ui';

// Typed against the protocol's constants, so a rename fails the type check without a value import.
export const RENDER_RECEIPT_ACTION: typeof A2UI_RENDER_RECEIPT_ACTION = 'jini.surfaceMounted';
const RENDER_RECEIPT_PROPERTY: typeof A2UI_RENDER_RECEIPT_PROPERTY = 'renderReceipt';

/**
 * How long to wait, after sending a surface's components, for the renderer to report it rejected them
 * or drew them before giving up waiting and reporting the draw as `unconfirmed`.
 *
 * There is no guaranteed success acknowledgment on this channel: an older renderer sends no receipt,
 * and a tab may be closed or a chart still loading. Only a renderer relaying a catalog-validation
 * refusal (through the same action pipe a button click uses) or a receipt ever sends anything back. So
 * `exchange.receive()` alone would hang for the full idle TTL on every silent render. Racing it
 * against a short timer turns "wait forever for a message that isn't coming" into "wait a bit, then
 * say nothing confirmed it": long enough for a same-origin round trip (interpreter
 * validation is synchronous; the only latency is the relay POST), short enough not to stall the
 * model on every ordinary, successful draw.
 */
const DEFAULT_RENDER_REJECTION_GRACE_MS = 4000;

export type RenderA2uiSurfaceOutcome =
  | { readonly rendered: true; readonly renderStatus: 'drawn' }
  | { readonly rendered: true; readonly renderStatus: 'table'; readonly detail: string }
  | { readonly delivered: true; readonly renderStatus: 'unconfirmed' }
  | {
      readonly rendered: false; readonly renderStatus: 'failed';
      readonly reason: 'schema-rejected' | 'rejected-by-renderer'; readonly detail: string;
      /** The renderer's error code, when it sent one. */
      readonly code?: string;
    };

/** What one inbound message says about the draw; `undefined` when it says nothing about it.
 * `ack.params.message` is the renderer's relayed `RendererToAgentMessage`. Only its `error` shape means
 * "refused"; an `action`/`functionResponse` can never mean refusal here (this renders once and never
 * asks a question a click would answer). One reserved `action` is the renderer's receipt. */
function renderAnswerOf({ ack }: { ack: SurfaceMessage }, _optional = {}): RenderA2uiSurfaceOutcome | undefined {
  if (ack.status !== 'received') return undefined;
  const inbound = ack.params['message'] as { error?: { message?: unknown; code?: unknown }; action?: { name?: unknown; context?: unknown } } | null;
  if (typeof inbound !== 'object' || inbound === null) return undefined;
  if ('error' in inbound) return refusalOf(inbound.error);
  return inbound.action?.name === RENDER_RECEIPT_ACTION ? receiptOf(inbound.action.context) : undefined;
}

/** The page wrote this text, and it goes to the model and the run record, so it is sanitized here. */
function refusalTextOf({ error }: { error: { message?: unknown } | undefined }): string {
  if (typeof error?.message !== 'string') return 'The browser rejected this surface.';
  return sanitizeUntrustedText({ text: error.message }, { keepIdentifiers: true, maxLength: 2000 });
}

function rendererCode(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value) || /\s/.test(value)) return undefined;
  // Even identifier-shaped strings can match credential patterns.
  return sanitizeUntrustedText({ text: value }, { keepIdentifiers: true, maxLength: 64 }) === value ? value : undefined;
}

function refusalOf(error: { message?: unknown; code?: unknown } | undefined): RenderA2uiSurfaceOutcome {
  const code = rendererCode(error?.code);
  return {
    rendered: false, renderStatus: 'failed', reason: 'rejected-by-renderer',
    detail: refusalTextOf({ error }),
    ...(code === undefined ? {} : { code }),
  };
}

function receiptOf(context: unknown): RenderA2uiSurfaceOutcome | undefined {
  const { renderStatus, reason } = (context ?? {}) as { renderStatus?: unknown; reason?: unknown };
  if (renderStatus === 'drawn') return { rendered: true, renderStatus };
  if (renderStatus !== 'table') return undefined;
  const detail = typeof reason === 'string'
    ? sanitizeUntrustedText({ text: reason }, { keepIdentifiers: true, maxLength: 2000 })
    : 'A chart could not be drawn (CHART_RENDER_FAILED).';
  return { rendered: true, renderStatus, detail };
}

/** Resolves with the next inbound message that is a receipt or refusal, or `unconfirmed` if none arrives
 * within `graceMs`. The loser of the race is not cancelled: the caller's `exchange.close()` resolves any
 * still-pending `receive()` with `{status: "abandoned"}` moments later. The expired check discards the late result. */
async function awaitRenderAnswer({ exchange, graceMs }: { exchange: SurfaceExchange; graceMs: number }, _optional = {}): Promise<RenderA2uiSurfaceOutcome> {
  const unconfirmed = { delivered: true, renderStatus: 'unconfirmed' } as const;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  const deadline = new Promise<typeof unconfirmed>((resolve) => {
    timer = setTimeout(() => {
      expired = true;
      resolve(unconfirmed);
    }, graceMs);
  });
  const receiveAnswer = async (): Promise<RenderA2uiSurfaceOutcome> => {
    for (;;) {
      const ack = await exchange.receive({});
      // A closed exchange has no more to say, so waiting on would spin until the deadline.
      if (expired || ack.status !== 'received') return unconfirmed;
      const answer = renderAnswerOf({ ack });
      if (answer) return answer;
    }
  };
  try {
    return await Promise.race([receiveAnswer(), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Opens one exchange bound to `toolId`/`principalId` on the render receipt channel, creates a display-only
 * surface, sends `components`, then waits up to the grace period for a renderer receipt or refusal. Always closes
 * the exchange.
 * @complexity O(components) validation; one exchange and one timer per call.
 */
export async function renderA2uiSurface(
  { exchanges, emitSurface, toolId, principalId, components, parseAgentMessage, catalog, displayOnlyProperty }: {
    exchanges: SurfaceExchangeStore; emitSurface: SurfaceEmitter; toolId: string; principalId: string; components: unknown[];
    /** The protocol's agent-to-renderer parser; every outgoing message is validated against it. */
    parseAgentMessage: typeof parseAgentToRendererMessage;
    /** The catalog the surface is created against (the host's `createLabCatalog({})`). */
    catalog: Pick<ReturnType<typeof createLabCatalog>, 'catalogId'>;
    /** The protocol's display-only surface property name (`A2UI_DISPLAY_ONLY_PROPERTY`). */
    displayOnlyProperty: string;
  },
  { rejectionGraceMs = DEFAULT_RENDER_REJECTION_GRACE_MS }: { rejectionGraceMs?: number } = {},
): Promise<RenderA2uiSurfaceOutcome> {
  const exchange = exchanges.open({ binding: { toolId, principalId, channel: RENDER_RECEIPT_ACTION }, emit: emitSurface });
  const surfaceId = exchange.id;

  const emitA2ui = async (message: AgentToRendererMessage): Promise<{ ok: true } | { ok: false; reason: string }> => {
    const validated = parseAgentMessage({ raw: message });
    if (!validated.ok) return { ok: false, reason: validated.message };
    await emitSurface({ channel: 'a2ui', payload: { message: validated.message } });
    return { ok: true };
  };

  try {
    // Display-only: this draws and asks nothing, so a chat must not read the surface as a question
    // while the call waits for a render result. `surfaceProperties` is an open record;
    // renderers ignore it.
    const created = await emitA2ui({
      version: 'v1.0',
      createSurface: { surfaceId, catalogId: catalog.catalogId, surfaceProperties: { [displayOnlyProperty]: true, [RENDER_RECEIPT_PROPERTY]: true }, dataModel: {} },
    });
    if (!created.ok) return { rendered: false, renderStatus: 'failed', reason: 'schema-rejected', detail: created.reason };

    const updated = await emitA2ui({ version: 'v1.0', updateComponents: { surfaceId, components: components as never } });
    if (!updated.ok) return { rendered: false, renderStatus: 'failed', reason: 'schema-rejected', detail: updated.reason };

    return await awaitRenderAnswer({ exchange, graceMs: rejectionGraceMs });
  } finally {
    exchange.close({});
  }
}

