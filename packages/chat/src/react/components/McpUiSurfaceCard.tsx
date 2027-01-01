import { trimChars } from '@jini-ai/core/primitives';
/**
 * @module components/McpUiSurfaceCard
 *
 * Renders MCP-UI Views inline in a chat transcript, fed by a message's `kind: 'ext', name: 'mcp-ui'`
 * events. Register the card with the chat's extension registry and {@link mcpUiSurfaceSlotKey}.
 *
 * Each event's `data` is expected to be an MCP `EmbeddedResource` carrying UI — exactly the object a
 * tool result's `content` array holds, unwrapped. One shape, deliberately: accepting several
 * wrappers would mean guessing which one an unfamiliar producer meant, and guessing wrong renders a
 * blank frame rather than an error.
 *
 * Events sharing a `ui://` URI are one View, not several: a stream may re-send an updated document
 * for a surface already on screen (a confirmation that became a result), so the LAST event for each
 * URI wins while first-appearance order is preserved. Re-keying by URI is also what stops an update
 * from being rendered as a second, duplicate dialog next to the first.
 *
 * Moved here from `@jini-ai/ui`'s `react/mcp-ui/` 2026-08-03, alongside the `@jini-ai/chat`
 * consolidation: this is an ext-event renderer for a chat transcript (chat-domain), not a generic
 * ui primitive, and its sibling `A2uiSurfaceCard.tsx` already lived here. Moving it also removed a
 * real `ui → chat` edge that would otherwise have formed a cycle with `@jini-ai/chat`'s own new
 * dependency on `@jini-ai/ui`. `McpUiHost`/`McpUiToolCallHandler`/`parseUIResource`/`readPreferredFrameSize` still
 * come from `@jini-ai/ui/mcp-ui`, which owns the actual sandboxed-iframe hosting and MCP-UI
 * resource vocabulary — genuinely ui-generic, with real consumers beyond this one component.
 *
 * ## The parent-DOM mirror
 *
 * A surface renders inside a real, `@mcp-ui/client`-managed sandboxed iframe (see
 * `@jini-ai/ui/mcp-ui`'s `useMcpUiHost.ts` module doc for the 2026-08-18 swap from a hand-rolled
 * `srcdoc` frame to the official `AppRenderer`), which — regardless of the exact sandbox attributes
 * that swap changed — still renders the View at arm's length from the surrounding page: nothing
 * this package or its caller controls directly reaches into that frame's DOM. `page.find_elements`
 * (`@jini-ai/agentic`'s page-control capability) scans the PARENT document only, so no amount of
 * `data-agent-*` tagging inside the frame (see `surfaces/document.ts`'s `renderActions`) makes a
 * surface's pending confirmation, or its buttons' labels, discoverable to it. `readActionPlan`
 * (this component's other new import)
 * gives this component the same `{title, actions}` a surface renders as real buttons, via a typed
 * `_meta` channel rather than scraping HTML — see `MCP_UI_ACTION_PLAN_META_KEY`'s own doc.
 *
 * What this component does with that plan is deliberately narrow: publish a single, `status`-role,
 * DISCOVERY-ONLY region per surface — `page.find_elements` can learn a confirmation is pending and
 * what its buttons are called, but NOTHING here carries a `data-agent-element` handle for an
 * individual action. `page.click` (`dom-page-driver.ts`) does not consult `data-agent-role` at all;
 * it activates whatever a handle resolves to, unconditionally. So there is no such thing as a
 * "safely" clickable mirror button — publishing one at all would let the same live agent that
 * raised the confirmation answer its own dialog, defeating the human gate the surface exists to
 * enforce. That capability may be built deliberately later (the owner has floated letting an agent
 * confirm non-destructive actions, e.g. on a timer) but it is a real policy decision — which tool
 * calls, what gates it, an audit trail — not a default this visibility fix should smuggle in.
 *
 * `aria-hidden="true"` plus `display: none`: the mirror exists purely for a DOM-attribute scanner,
 * never for a human — the real dialog is already visible (and, once resolved, readable) in the
 * iframe right next to it. Without `aria-hidden` a screen-reader user would hear the confirmation's
 * title and button labels announced twice, in slightly different words, once from the live dialog
 * and once from this region — `role="status"` is an implicit `aria-live="polite"` region, so it
 * would self-announce on mount even before being focused. Verified empirically, not assumed, that
 * hiding it this way does not also make it invisible to `find_elements`: that capability never
 * filters its result set by visibility (`dom-page-driver.ts`'s `findElements`), only annotates a
 * `visible` field in per-element STATE when a caller opts into it — see the regression tests added
 * against the real driver in `@jini-ai/agentic`.
 */
import { questionAnswerFromResult, questionAnswerLabel } from '../../core/question-answer.js';
import { MidRunUserMessage } from './MidRunUserMessage.js';
import { Fragment, useMemo, useState } from 'react';
import { McpUiHost } from '../surfaces.js';
import {
  MCP_UI_BATCH_ITEM_META_KEY,
  parseUIResource,
  readActionPlan,
  readExpiresAt,
  readPreferredFrameSize,
  type McpUiActionPlan,
  type McpUiToolCallHandler,
  type UIResource,
} from '@jini-ai/protocol/mcp-ui';
import { defaultExtEventRendererRegistry, type ExtEventRendererRegistry, type ExtEventCall, type ExtEventRenderProps } from '../ext-event-renderer-registry.js';
import { useT } from '../hooks/context.js';
import { useSurfaceExpiry, type SurfaceExpiryClock } from '../hooks/useSurfaceExpiry.js';
import { closedSurfaceLabel, reportDeliveredAnswer } from './mcp-ui-surface-state.js';
import { surfaceQuestionInput } from './mcp-ui-question-input.js';
import { useSurfaceRecovery } from '../hooks/useSurfaceRecovery.js';

/** The `kind: 'ext'` event name this renderer claims. */
export const MCP_UI_EXT_EVENT_NAME = 'mcp-ui';

export interface McpUiSurfaceCardProps extends ExtEventRenderProps {
  /**
   * Where the sandbox proxy page is served. Required since 2026-08-18, when this card's rendering
   * switched from a hand-rolled `srcdoc` iframe to the real `@mcp-ui/client` `AppRenderer`, which
   * mounts every View through a real, separately-served proxy page rather than inline HTML — see
   * `@jini-ai/ui/mcp-ui`'s `SANDBOX_PROXY_HTML` (in `packages/ui/src/features/mcp-ui/sandbox-proxy.ts`) for what must be running at
   * that URL and why this package cannot supply a default itself.
   */
  sandboxProxyUrl: URL;
  /** Executes a tool a View asked for. Omit and every `tools/call` is refused — visibly, in the dialog. */
  onToolCall?: McpUiToolCallHandler;
  onOpenLink?: (url: string) => void;
  /**
   * Ceiling for a View's self-reported height, forwarded to every `McpUiHost` this card renders.
   * Omit to keep `McpUiHost`'s own `DEFAULT_MAX_HEIGHT` (720px) — a reasonable default for a
   * full-width transcript, but well past what a narrow docked pane can show without excessive
   * scrolling for content taller than its `preferredFrameSize` guess. A host embedding this card in
   * a fixed-width sidebar should pass a cap sized to its own viewport.
   */
  maxHeight?: number | undefined;
  /**
   * Time source for a card's answer deadline (`MCP_UI_EXPIRES_AT_META_KEY`). Omit for the wall clock;
   * a test injects a fake one to step through the countdown.
   */
  expiryClock?: SurfaceExpiryClock;
}

/** Collapses the event stream to the newest resource per `ui://` URI, in first-appearance order. */
function latestResourcesByUri(events: readonly unknown[]): readonly UIResource[] {
  const byUri = new Map<string, UIResource>();
  for (const event of events) {
    const resource = parseUIResource({ value: event });
    if (resource === undefined) continue;
    byUri.set(resource.resource.uri, resource);
  }
  return [...byUri.values()];
}

/**
 * Builds a valid `data-agent-element` handle from a surface's `ui://` URI.
 *
 * Handles are `[a-z0-9]+(-[a-z0-9]+)*` (`@jini-ai/agentic`'s `HANDLE_PATTERN`) — narrower than a
 * URI, which carries `:`, `/`, and whatever characters a producer's own id scheme uses. Rather than
 * assume every producer's URI already happens to satisfy that pattern (`agentHandle()` THROWS on a
 * handle that does not, which would take down the whole surface card's render for an otherwise
 * perfectly valid resource), this sanitizes unconditionally: lowercase, collapse every run of
 * disallowed characters to one hyphen, trim the ends. A URI already shaped like
 * `ui://host/deployment-execute-static-publish/<uuid>` survives this close to verbatim; this only
 * has teeth for a producer whose id scheme this package has never seen.
 */
function pendingMirrorHandle(uri: string): string {
  // Never empty: only resources whose URI starts with `ui://` reach a card (`@jini-ai/ui/mcp-ui`'s
  // resource parser rejects every other scheme), so the sanitized handle always keeps at least `ui`.
  const sanitized = trimChars({ text: uri.toLowerCase().replace(/[^a-z0-9]+/g, '-'), chars: '-' });
  return `mcp-ui-pending-${sanitized}`;
}

/** The one label a mirror region carries — what is pending, and what an agent could report or wait on. */
function pendingMirrorLabel(t: ReturnType<typeof useT>, plan: McpUiActionPlan): string {
  const actionLabels = plan.actions.map((action) => action.label).join(', ');
  return t('A confirmation is pending human response: "{title}". Buttons: {actions}.', {
    title: plan.title,
    actions: actionLabels === '' ? t('none') : actionLabels,
  });
}

/**
 * The parent-DOM, discovery-only echo of one surface's pending action plan — see this module's own
 * doc for what it is, why it carries no clickable handle, and why it is hidden from both sighted
 * and screen-reader users. A standalone component (rather than inline JSX in the `.map` below)
 * purely so its narrow job — one `<div>`, a handful of static attributes — reads as a complete,
 * self-contained unit rather than a growing side-branch of `McpUiSurfaceCard`'s own return.
 */
function PendingSurfaceMirror({ uri, plan, t }: { uri: string; plan: McpUiActionPlan; t: ReturnType<typeof useT> }) {
  return (
    <div
      aria-hidden="true"
      style={{ display: 'none' }}
      data-agent-element={pendingMirrorHandle(uri)}
      data-agent-role="status"
      data-agent-label={pendingMirrorLabel(t, plan)}
    />
  );
}

/** Prefer the question as the frame title; untitled resources retain their URI fallback.
 * @complexity O(h + c) for fallback markup and controls; metadata needs O(1), no effects.
 */
function surfaceQuestionTitle({ resource }: { resource: UIResource }, _options = {}): string {
  const input = surfaceQuestionInput({ resource, input: undefined }) as { title?: unknown } | undefined;
  return typeof input?.title === 'string' ? input.title : resource.resource.uri;
}

/** A closed card: the question's title, when the call gave one, and why it is closed. */
function ClosedSurface({ call, label }: { call: ExtEventCall | undefined; label: string }) {
  return (
    <div className="mcpui-surface-card mcpui-surface-card-closed" role="status">
      {questionAnswerLabel({ input: call?.input, text: label })}
    </div>
  );
}

/** What ties this card to its call's result: the batch item that raised it, and the call's card count. */
function cardIdentity({ resource, callSurfaceCount }: { resource: UIResource | undefined; callSurfaceCount: number | undefined }, _options = {}) {
  return { itemIndex: resource?.resource._meta?.[MCP_UI_BATCH_ITEM_META_KEY], callSurfaceCount };
}

/** The live card's answer lifecycle: its deadline and delivery notification, using their existing owners. */
function surfaceInteraction(
  { resource, answered, onToolCall, onAnswered, onAnswerText, onCancelled, call }: {
    resource: UIResource | undefined;
    answered: boolean | undefined;
    onToolCall: McpUiToolCallHandler | undefined;
    onAnswered: (() => void) | undefined;
    onAnswerText: ((answerText: string) => void) | undefined;
    onCancelled: () => void;
    call: ExtEventCall | undefined;
  },
  _options: Record<string, never> = {},
) {
  // An answered card has no deadline left: its countdown goes, and the deadline passing while the
  // answer's work still runs must not relabel it "This question expired".
  const expiresAtMs = resource === undefined || answered === true ? undefined : readExpiresAt({ resource });
  // Reports the person's delivered answer to the row, which stops the "Waiting for your answer" line.
  const toolCall = onToolCall === undefined || onAnswered === undefined ? onToolCall : reportDeliveredAnswer({ onToolCall, onAnswered, onAnswerText, onCancelled, input: call?.input });
  return { expiresAtMs, toolCall };
}

/**
 * A delivered Cancel click closes its card as "Cancelled", whatever the call's result later says.
 * Held for this view only: after a reload the label again comes from the result alone.
 */
function useCancelledClick({ uri }: { uri: string | undefined }, _options = {}) {
  const [cancelledUri, setCancelledUri] = useState<string>();
  return {
    onCancelled: () => setCancelledUri(uri),
    closedLabel: ({ closed, t }: { closed: string | undefined; t: ReturnType<typeof useT> }) =>
      closed !== undefined && uri !== undefined && cancelledUri === uri ? t('Cancelled') : closed,
  };
}

/** Hooks McpUiSurfaceCard calls; defaults to the real ones, a test hands in fakes. */
const defaultMcpUiSurfaceCardHooks = { useT, useSurfaceRecovery, useSurfaceQuestionCall, useSurfaceExpiry, useCancelledClick };
type McpUiSurfaceCardHooks = typeof defaultMcpUiSurfaceCardHooks;

/** Registered against `ext-event-renderer-registry.ts`'s `'mcp-ui'` name — see module doc. */
export function McpUiSurfaceCard({ events, sandboxProxyUrl, onToolCall, onOpenLink, maxHeight, call, runStreaming, expiryClock, answered, onAnswered, onAnswerText, answerText, answerRecorded, callSurfaceCount, hooks = defaultMcpUiSurfaceCardHooks }: McpUiSurfaceCardProps & { hooks?: McpUiSurfaceCardHooks | undefined }) {
  const t = hooks.useT();
  const originalResources = useMemo(() => latestResourcesByUri(events), [events]);
  const recovery = hooks.useSurfaceRecovery({ resource: originalResources.length === 1 ? originalResources[0] : undefined,
    call, runStreaming, onToolCall });
  const { resources, currentEvents, currentCall } = recoveredView({ recovery, resources: originalResources, events, call });
  // One card per slot is the registered shape (`mcpUiSurfaceSlotKey`), so `call` belongs to exactly
  // that card. A group holding several URIs has no single call to judge them by, and stays live.
  const single = resources.length === 1 ? resources[0] : undefined;
  const { displayCall, input, standalone } = hooks.useSurfaceQuestionCall({ events: currentEvents, call: currentCall });
  const cancelClick = hooks.useCancelledClick({ uri: single?.resource.uri });
  const { expiresAtMs, toolCall } = surfaceInteraction({ resource: single, answered, onToolCall: recovery.onToolCall, onAnswered, onAnswerText, onCancelled: cancelClick.onCancelled, call: displayCall });
  const expiry = hooks.useSurfaceExpiry(
    { expiresAtMs },
    expiryClock === undefined ? {} : { clock: expiryClock },
  );
  const closed = single === undefined
    ? undefined
    : closedSurfaceLabel({ t, call: currentCall, runStreaming: recovery.live || runStreaming,
      documentsForUri: currentEvents.length, expired: expiry?.expired === true }, cardIdentity({ resource: single, callSurfaceCount }));
  // A completed call answered the original document; a replacement outcome or retry owns its view.
  const answer = recordedOrTypedAnswer({ events: currentEvents, call: currentCall, input, answerText });
  return <SurfaceCardContent resources={resources} single={single} answerRecorded={answerRecorded}
    answer={answer} closed={cancelClick.closedLabel({ closed, t })} call={displayCall} standalone={standalone} t={t} sandboxProxyUrl={sandboxProxyUrl}
    toolCall={toolCall} onOpenLink={onOpenLink} maxHeight={maxHeight} expiry={expiry} />;
}

/** A completed call's answer, when exactly one document was shown for it; else the answer the host typed. */
function recordedOrTypedAnswer({ events, call, input, answerText }: {
  events: readonly unknown[];
  call: ExtEventCall | undefined;
  input: ExtEventCall['input'];
  answerText: string | undefined;
}, _options = {}): string | undefined {
  return (events.length === 1 ? questionAnswerFromResult({ result: call?.result, input }) : undefined) ?? answerText;
}

/** What the card shows after recovery: a restored document replaces the originals and leaves no call to judge it by. */
function recoveredView({ recovery, resources, events, call }: {
  recovery: ReturnType<typeof useSurfaceRecovery>;
  resources: ReturnType<typeof latestResourcesByUri>;
  events: McpUiSurfaceCardProps['events'];
  call: McpUiSurfaceCardProps['call'];
}, _options = {}) {
  return {
    resources: recovery.restored && recovery.resource ? [recovery.resource] : resources,
    currentEvents: recovery.restored && recovery.resource ? [recovery.resource] : events,
    currentCall: recovery.restored ? undefined : call,
  };
}

/** A standalone form's call may lack the question; its current document supplies the title and
 * option labels, so retry answers read as labels rather than raw values from the replaced question.
 * Receipt recovery retains the original document separately in useSurfaceAnswerContexts. */
function useSurfaceQuestionCall({ events, call }: { events: readonly unknown[]; call: ExtEventCall | undefined }, _options = {}) {
  const resource = parseUIResource({ value: events.at(-1) });
  const input = useMemo(() => surfaceQuestionInput({ resource, input: call?.input }),
    [resource?.resource.text, resource?.resource._meta, call?.input]);
  const displayCall: ExtEventCall = call === undefined ? { name: '', input } : { ...call, input };
  return { displayCall, input, standalone: input !== call?.input };
}

/** A recorded receipt closes the card even while its readable answer is still arriving. */
function recordedAnswerLabel({ answer, closed, t }: {
  answer: string | undefined; closed: string | undefined; t: ReturnType<typeof useT>;
}, _options = {}): string {
  return answer ?? closed ?? t('Answered');
}

/** A single answered card: closed with its label, plus the optimistic bubble until a receipt owns it.
 * @complexity O(1), no effects.
 */
function answeredSurface({ answerRecorded, answer, closed, call, standalone, t }: {
  answerRecorded: McpUiSurfaceCardProps['answerRecorded'];
  answer: string | undefined;
  closed: string | undefined;
  call: McpUiSurfaceCardProps['call'];
  standalone: boolean;
  t: ReturnType<typeof useT>;
}, _options = {}) {
  // MOVE: The accepted-input receipt owns its bubble; the closed card retains the question's context.
  if (answerRecorded) return <ClosedSurface call={call} label={recordedAnswerLabel({ answer, closed, t })} />;
  if (answer === undefined) return undefined;
  const label = answer === 'Declined' ? t('Declined') : answer;
  return <><ClosedSurface call={call} label={label} /><MidRunUserMessage events={[{ text: standalone ? questionAnswerLabel({ input: call?.input, text: label }) : label }]} /></>;
}

/** Rendering priority stays receipt, answer, closure, then the live documents. */
function SurfaceCardContent({ resources, single, answerRecorded, answer, closed, call, standalone, t,
  sandboxProxyUrl, toolCall, onOpenLink, maxHeight, expiry }: {
  resources: readonly UIResource[];
  single: UIResource | undefined;
  answerRecorded: McpUiSurfaceCardProps['answerRecorded'];
  answer: string | undefined;
  closed: string | undefined;
  call: McpUiSurfaceCardProps['call'];
  standalone: boolean;
  t: ReturnType<typeof useT>;
  sandboxProxyUrl: URL;
  toolCall: McpUiToolCallHandler | undefined;
  onOpenLink: McpUiSurfaceCardProps['onOpenLink'];
  maxHeight: number | undefined;
  expiry: ReturnType<typeof useSurfaceExpiry>;
}) {
  const frameTitle = useMemo(() => single === undefined ? undefined : surfaceQuestionTitle({ resource: single }),
    [single?.resource.uri, single?.resource.text, single?.resource._meta]);
  const answered = single === undefined ? undefined : answeredSurface({ answerRecorded, answer, closed, call, standalone, t });
  if (answered !== undefined) return answered;
  if (closed !== undefined) return <ClosedSurface call={call} label={closed} />;

  if (resources.length === 0) {
    // Visible rather than silent: an `ext` event named `mcp-ui` that carries no parseable resource
    // is a producer bug, and a transcript that renders nothing for it hides the bug behind what
    // looks like an ordinary empty turn.
    return (
      <div className="mcpui-surface-card mcpui-surface-card-empty" role="status">
        {t('This MCP-UI event carried no renderable resource.')}
      </div>
    );
  }

  return (
    <div className="mcpui-surface-card">
      {resources.map((resource) => {
        const preferred = readPreferredFrameSize({ resource });
        const height = preferred === undefined ? undefined : Number.parseInt(preferred[1], 10);
        const plan = readActionPlan({ resource });
        return (
          <Fragment key={resource.resource.uri}>
            <McpUiHost
              title={frameTitle ?? surfaceQuestionTitle({ resource })}
              html={resource.resource.text}
              sandboxProxyUrl={sandboxProxyUrl}
              toolName={resource.resource.uri}
              {...(toolCall === undefined ? {} : { onToolCall: toolCall })}
              {...(onOpenLink === undefined ? {} : { onOpenLink })}
              {...(height === undefined || Number.isNaN(height) ? {} : { initialHeight: height })}
              maxHeight={maxHeight}
            />
            {plan !== undefined && <PendingSurfaceMirror uri={resource.resource.uri} plan={plan} t={t} />}
          </Fragment>
        );
      })}
      {expiry?.expired === false && (
        <p className="mcpui-surface-expiry" role="timer">{t('Expires in {time}', { time: expiry.remaining })}</p>
      )}
    </div>
  );
}

/**
 * The ext-event slot key for MCP-UI: one slot per `ui://` URI. Each resource is its own card, so a
 * run's second card renders where it arrived instead of inside the first card's slot, while a
 * re-emitted resource with the same URI still updates its card in place. Pass it as
 * `registerExtEventRenderer({ name: MCP_UI_EXT_EVENT_NAME, renderer }, { slotKey: mcpUiSurfaceSlotKey })`
 * when registering an MCP-UI renderer.
 */
export function mcpUiSurfaceSlotKey({ data }: { data: unknown }): string | undefined {
  return parseUIResource({ value: data })?.resource.uri;
}

/**
 * Registers {@link McpUiSurfaceCard} against the ext-event registry.
 *
 * @param options.sandboxProxyUrl - See {@link McpUiSurfaceCardProps.sandboxProxyUrl}. Required for
 * the same reason it is required there — every View this registers a renderer for now mounts
 * through a real, host-served sandbox proxy page rather than inline HTML.
 * @param options.onToolCall - The tool executor every View in the transcript calls through. This is
 * the one dependency a host must supply — the card cannot know what "run this tool" means, and
 * hardcoding a transport here would make the component unusable in any host with a different one.
 * @param options.name - Override the claimed event name. Only useful for a host multiplexing two
 * independent MCP-UI streams.
 * @param options.maxHeight - See {@link McpUiSurfaceCardProps.maxHeight}. A host with a fixed-width
 * pane (a docked sidebar rather than a full-width transcript) should set this once here instead of
 * accepting the library's full-width-oriented 720px default.
 * @param options.registry - Owned registry bound to JiniChatProvider; omitted for the global default.
 * @returns An unregister handle, so a test or a hot reload can dispose cleanly.
 */
export function registerMcpUiSurfaceRenderer(options: {
  sandboxProxyUrl: URL;
  onToolCall?: McpUiToolCallHandler;
  onOpenLink?: (url: string) => void;
  name?: string;
  maxHeight?: number;
  /** Register in owned state when supplied; otherwise preserve the global API. */
  registry?: ExtEventRendererRegistry;
}): () => void {
  const registry = options.registry ?? defaultExtEventRendererRegistry;
  const register = (name: string) => registry.register({ name, renderer: (props) => (
    <McpUiSurfaceCard
      {...props}
      sandboxProxyUrl={options.sandboxProxyUrl}
      {...(name === 'note-card' || options.onToolCall === undefined ? {} : { onToolCall: options.onToolCall })}
      {...(options.onOpenLink === undefined ? {} : { onOpenLink: options.onOpenLink })}
      maxHeight={options.maxHeight}
    />
  ) }, { slotKey: mcpUiSurfaceSlotKey });
  const unregister = register(options.name ?? MCP_UI_EXT_EVENT_NAME);
  if (options.name !== undefined) return unregister;
  const unregisterNote = register('note-card');
  return () => { unregisterNote(); unregister(); };
}
