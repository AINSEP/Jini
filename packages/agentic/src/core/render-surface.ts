/**
 * @file Draw one arbitrary A2UI component tree on a live surface channel, once, with no scripted
 * follow-up, and report whether the renderer refused it. The caller passes a flat `components` array
 * (`{id, component, ...props}`, children referenced by id, exactly one `root`) learned from its own
 * component search/describe tools. The host owns the tool id, permission and model-facing notes.
 */
import { renderA2uiSurface, RENDER_RECEIPT_ACTION, type RenderA2uiSurfaceOutcome } from './render-one-shot.js';
import { buildDomainRegistrations, checkToolDescription, defineTool, indexCatalogById } from '@jini-ai/core';
import type { AgentToolDefinition, DerivedRiskByToolId, SurfaceEmitter, SurfaceExchange, SurfaceExchangeStore, SurfaceMessage, ToolExecutionContext, ToolHandler, ToolMetadataById, ToolRegistration } from '@jini-ai/core';
import type { createLabCatalog, parseAgentToRendererMessage, ActionMessagePayload, AgentToRendererMessage } from '@jini-ai/protocol/a2ui';

/**
 * The protocol's agent-to-renderer parser, supplied by the host. The surface helpers take it (and
 * the catalog) as arguments so this package keeps a type-only edge on the protocol package.
 */
export type ParseAgentToRendererMessage = typeof parseAgentToRendererMessage;

/** The slice of a catalog (`createLabCatalog`'s result) a surface is created against. */
export type A2uiSurfaceCatalog = Pick<ReturnType<typeof createLabCatalog>, 'catalogId'>;

/** The model-facing notes a host words for the one-shot render tool's non-schema outcomes. */
export interface RenderUiToolCopy {
  /** Returned when the execution has no live surface channel to draw on. */
  readonly noSurfaceChannelNote: string;
  /** Returned after a confirmed draw: tells the model what the human now sees and where. */
  readonly renderedNote: string;
  /** Returned when the renderer refused the surface: tells the model not to claim it rendered. */
  readonly rejectedNote: string;
}

/** The host's registration policy for the one-shot render tool (what `buildDomainRegistrations` needs). */
export interface RenderUiToolRegistrationPolicy {
  readonly domain: string;
  /** Names the host catalog module in drift errors. */
  readonly catalogModule: string;
  readonly metadata: ToolMetadataById;
  readonly derivedRisk: DerivedRiskByToolId;
}

/** A fact about the channel, kept apart from the host's note: only refusals and receipts are ever
 * reported back, and neither came in time. */
const UNCONFIRMED_RENDER = 'The visual was sent to the chat. Do not send it again. Nothing confirms it was drawn, so do not state that the user can see it.';
const TABLE_RENDER = 'A chart could not be drawn, so the user sees its data as a table. Do not send it again, and do not say a chart is shown.';

/** Runs one render for an execution: the handler's body, split out so registration stays a binding. */
async function runRenderUiTool(
  { ctx, emitSurface, args, rejectionGraceMs }: {
    ctx: ToolExecutionContext; emitSurface: SurfaceEmitter | undefined; rejectionGraceMs: number | undefined;
    args: Pick<CreateRenderUiToolRegistrationsArgs, 'exchanges' | 'tool' | 'copy' | 'parseAgentMessage' | 'catalog' | 'displayOnlyProperty'>;
  },
  _optional = {},
): Promise<unknown> {
  const { exchanges, tool, copy, parseAgentMessage, catalog, displayOnlyProperty } = args;
  if (!emitSurface) {
    return { rendered: false, renderStatus: 'failed', reason: 'no-surface-channel', note: copy.noSurfaceChannelNote };
  }
  const components = (ctx.input as { components?: unknown[] }).components ?? [];
  const outcome = await renderA2uiSurface(
    { exchanges, emitSurface, toolId: tool.name, principalId: ctx.principal.id, components, parseAgentMessage, catalog, displayOnlyProperty },
    rejectionGraceMs == null ? {} : { rejectionGraceMs },
  );
  return renderToolResultOf({ outcome, copy });
}

/** The model-facing result of one render. Unconfirmed carries no `rendered` field, so a truthiness
 * check on it can never read an unconfirmed draw as drawn. */
function renderToolResultOf({ outcome, copy }: { outcome: RenderA2uiSurfaceOutcome; copy: RenderUiToolCopy }, _optional = {}) {
  if (outcome.renderStatus === 'unconfirmed') return { ...outcome, note: UNCONFIRMED_RENDER };
  if (outcome.renderStatus === 'drawn') return { ...outcome, note: copy.renderedNote };
  if (outcome.renderStatus === 'table') return { rendered: true, renderStatus: 'table', reason: outcome.detail, note: TABLE_RENDER };
  return outcome.reason === 'schema-rejected' ? outcome : { ...outcome, note: copy.rejectedNote };
}

/** Arguments for {@link createRenderUiToolRegistrations}; every collaborator is host-supplied. */
export interface CreateRenderUiToolRegistrationsArgs {
  /** The host-owned catalog entry (name, description, permission, input schema `{components: [...]}`). */
  readonly tool: AgentToolDefinition;
  readonly exchanges: SurfaceExchangeStore;
  readonly parseAgentMessage: ParseAgentToRendererMessage;
  readonly catalog: A2uiSurfaceCatalog;
  readonly displayOnlyProperty: string;
  readonly copy: RenderUiToolCopy;
  readonly registration: RenderUiToolRegistrationPolicy;
}

const renderPurpose = 'Display a chart, table, or other visual for the user in the current conversation.';
const renderSearch = {
  keywords: 'display render show draw chart graph table dashboard visualize results inline chat put a here me build view embed in',
  queries: [
    'Show me a chart of these results right here in the chat.',
    'Draw a table so I can compare these numbers.',
    'Put a dashboard with these figures in the conversation.',
  ],
} as const;

function renderUiDefinition({ tool, registration }: CreateRenderUiToolRegistrationsArgs): AgentToolDefinition {
  const metadata = tool.metadata ?? registration.metadata[tool.name];
  const withSearch = { ...tool, metadata: {
    title: 'Show a visual in chat',
    ...metadata,
    search: { ...renderSearch, ...metadata?.search },
  } };
  const { purpose, description } = tool;
  // Hosts can already supply a complete authored definition for their own component catalog.
  if (purpose && checkToolDescription({ purpose, description }).length === 0) return defineTool({ ...withSearch, purpose });
  return defineTool({
    ...withSearch,
    purpose: renderPurpose,
    description: [
      renderPurpose,
      'Use when: A chart, comparison table, or another visual will make the results easier to understand.',
      "Don't use when: You need the user to answer a question. Use the available question tool.",
      `Arguments: Find allowed display elements with search_components and check each one's fields with describe_component. Supply a list whose root links to its children by id. ${description.replace(/\s+/g, ' ').trim()}`.trimEnd(),
      'Returns: renderStatus drawn, table (a chart fell back to its data), failed (with a reason), or unconfirmed (sent; do not send it again).',
      'Side effects: Displays a visual for the user without saving content or changing records.',
      'Fails when: The conversation cannot show a live display, the component list is invalid, or the display rejects it.',
    ].join('\n'),
  });
}

/**
 * Registers the generic "draw whatever the model sends" tool: a one-shot, write-nothing A2UI render
 * that reports drawn only on a renderer receipt (see {@link renderA2uiSurface}). The
 * host owns the tool definition, the model-facing notes and the registration policy; this owns the
 * behaviour — no-channel answer, `components` extraction, and outcome-to-result mapping.
 * @param _optional.rejectionGraceMs - Test seam shrinking the refusal grace period; production omits it.
 * @complexity O(components) per call.
 */
export function createRenderUiToolRegistrations(
  args: CreateRenderUiToolRegistrationsArgs,
  { rejectionGraceMs }: { rejectionGraceMs?: number } = {},
): ToolRegistration[] {
  const handlers: Record<string, ToolHandler> = {
    [args.tool.name]: (ctx, { emitSurface } = {}) => runRenderUiTool({ ctx, emitSurface, args, rejectionGraceMs }),
  };
  return buildDomainRegistrations({
    metadata: args.registration.metadata,
    domain: args.registration.domain,
    catalogModule: args.registration.catalogModule,
    catalog: indexCatalogById({ catalog: [renderUiDefinition(args)] }),
    handlers,
    derivedRisk: args.registration.derivedRisk,
  });
}

/**
 * Reads the `ActionMessagePayload` out of a delivered exchange message's `params`, or `undefined` if
 * this particular message was not an `action` (a `functionResponse`/`error` reaching a tool whose
 * surface has no `functionCall` action and raises no `error` of its own would be a client bug — so
 * refusing to guess, rather than throwing, is the same "degrade sanely" posture the browser side
 * already takes for shapes it does not expect).
 *
 * The actions route only ever delivers a message that already passed
 * `parseRendererToAgentMessage` — this is a re-read of already-validated data, not a second
 * validation pass.
 * @complexity O(1).
 */
export function a2uiActionOf({ params }: { params: Record<string, unknown> }, _optional = {}): ActionMessagePayload | undefined {
  const message = params['message'];
  if (typeof message !== 'object' || message === null || !('action' in message)) return undefined;
  const { action } = message as { action: ActionMessagePayload };
  // A render receipt is the renderer's, never the person's answer to a surface.
  return action.name === RENDER_RECEIPT_ACTION ? undefined : action;
}

/**
 * Validates an outgoing message against its own schema before it goes out over the wire, so a typo
 * in one of a tool's literal messages fails loudly at the sender instead of reaching the renderer as
 * a message it then has to reject.
 *
 * @param required.label - Names the sender (typically its tool id) in the thrown message.
 * @param required.parseAgentMessage - The protocol's agent-to-renderer parser, supplied by the host.
 * @returns The parsed message, exactly what the renderer will receive.
 * @throws Error `<label>: refusing to emit a message that fails its own schema: <reason>`.
 * @complexity O(message size) for the schema parse.
 */
export function validatedA2uiMessage({ message, label, parseAgentMessage }: { message: unknown; label: string; parseAgentMessage: ParseAgentToRendererMessage }, _optional = {}): AgentToRendererMessage {
  const validated = parseAgentMessage({ raw: message });
  if (!validated.ok) {
    throw new Error(`${label}: refusing to emit a message that fails its own schema: ${validated.message}`);
  }
  return validated.message;
}

/** The next inbound message that is not a render receipt. */
async function receiveAnswer(exchange: SurfaceExchange): Promise<SurfaceMessage> {
  for (;;) {
    const message = await exchange.receive({});
    if (message.status !== 'received' || !isRenderReceipt(message.params)) return message;
  }
}

function isRenderReceipt(params: Record<string, unknown>): boolean {
  return (params['message'] as { action?: { name?: unknown } } | null | undefined)?.action?.name === RENDER_RECEIPT_ACTION;
}

/** One open multi-turn A2UI exchange, as {@link withA2uiExchange} hands it to its `run`. */
export interface A2uiExchangeSession {
  /** The exchange id IS the surface id: A2UI correlates by its own `surfaceId`, and the actions route
   * cross-checks exactly this equality, so there is nothing else to smuggle it through. */
  readonly surfaceId: string;
  /** Emits one message after {@link validatedA2uiMessage} (labelled with the tool id). */
  readonly emit: (message: AgentToRendererMessage) => Promise<void>;
  /** Waits for the next inbound message (an action, or `expired`/`abandoned`). */
  readonly receive: () => Promise<SurfaceMessage>;
}

/**
 * Runs a scripted multi-turn A2UI conversation (`createSurface -> action -> updateComponents -> ...`)
 * over one exchange bound to `toolId`/`principalId` on the `a2ui` channel. The exchange is opened
 * BEFORE any message is sent — opening requires the emitter, so waiting on an unsent message is
 * unrepresentable. An abort of `signal` closes it (resolving a pending `receive` as abandoned).
 *
 * The exchange is always closed afterwards. Closing is idempotent: a conversation that ran to its
 * natural end is a no-op there, and the real cleanup happens only on an early return or an abort.
 * @complexity O(1) plus `run`'s own turns.
 */
export async function withA2uiExchange<T>(
  { exchanges, emitSurface, toolId, principalId, signal, run, parseAgentMessage }: {
    exchanges: SurfaceExchangeStore; emitSurface: SurfaceEmitter; toolId: string; principalId: string; signal: AbortSignal;
    run: (session: A2uiExchangeSession) => Promise<T>;
    /** The protocol's agent-to-renderer parser; every emitted message is validated against it. */
    parseAgentMessage: ParseAgentToRendererMessage;
  },
  _optional = {},
): Promise<T> {
  const exchange = exchanges.open({ binding: { toolId, principalId, channel: 'a2ui' }, emit: emitSurface });
  const emit = async (message: AgentToRendererMessage): Promise<void> => {
    await emitSurface({ channel: 'a2ui', payload: { message: validatedA2uiMessage({ message, label: toolId, parseAgentMessage }) } });
  };
  const closeOnAbort = () => exchange.close({});
  signal.addEventListener('abort', closeOnAbort, { once: true });
  try {
    return await run({ surfaceId: exchange.id, emit, receive: () => receiveAnswer(exchange) });
  } finally {
    signal.removeEventListener('abort', closeOnAbort);
    exchange.close({});
  }
}

export { renderA2uiSurface } from './render-one-shot.js';
export type { RenderA2uiSurfaceOutcome } from './render-one-shot.js';
