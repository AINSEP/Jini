import { useEffect, useRef } from 'react';
import { ToolInputError } from '@jini-ai/core';
import { orFallback, orFallbackSync } from '@jini-ai/core/errors/idioms';
import { formatIncidentCopy, UNAVAILABLE_ERROR_ID, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import { findCapabilityInputError, type CapabilityDef } from '@jini-ai/core/contracts/capabilities';

import { useChatSurfaces, type AgentModelContextToolRegistration } from '../../../surfaces.js';
import { CHAT_CAPABILITIES } from '@jini-ai/chat';
import type { ChatPaneAgentBridgeAccess, ChatPaneAgentControlOptions, ChatPaneAgentToolAction } from '../types.js';
import { definedProps } from '../../../util/defined-props.js';
import type { UseChatPaneResult } from './useChatPane.hooks.js';

import { describeChatPaneSendBlocker } from '../rules.js';
import { stateRevision, waitForStateChange } from './chat-state-wait.js';

export type UseChatPaneAgentControlOptions = ChatPaneAgentControlOptions & {
  readonly reporter?: Pick<ErrorReporter, 'record'> | undefined;
};

type Reporter = UseChatPaneAgentControlOptions['reporter'];

function requireStringField(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  if (typeof value !== 'string' || value.length === 0) throw new ToolInputError({ message: `"${key}" is required` });
  return value;
}

function optionalStringField(input: Record<string, unknown>, key: string): string | undefined {
  const value = input[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Gate for capabilities whose manifest entry sets `requiresConfirmation`. */
function requireConfirmation(input: Record<string, unknown>, what: string): void {
  if (input['confirm'] !== true) {
    throw new ToolInputError({ message: `"confirm" must be true — ${what} is destructive and needs explicit acknowledgement` });
  }
}

/** Content read off the page/transcript is untrusted input to whatever model reads it back. */
const MAX_RETURNED_CONTENT = 2000;

function summarizeContent(content: string): {
  content: string;
  truncated: boolean;
  originalLength: number;
} {
  return {
    content: content.slice(0, MAX_RETURNED_CONTENT),
    truncated: content.length > MAX_RETURNED_CONTENT,
    originalLength: content.length,
  };
}

/**
 * Routes through the pane's own guarded send (`rules.ts`'s blocker set + staged attachments +
 * composer reset + batch rotation + activity notification) rather than calling
 * `conversation.sendMessage` directly, so an agent-driven send cannot bypass what the composer
 * enforces. Throws a describable refusal when blocked.
 *
 * It also does not go the other obvious route — `composer.setDraft(prompt)` followed by `send()`.
 * `setDraft` is a React state update and is therefore asynchronous, so the `send()` immediately
 * after it would race the re-render and read a stale draft. Passing the prompt straight to
 * `sendPrompt` is what makes the agent-driven path deterministic.
 */
async function sendMessageAction(pane: UseChatPaneResult, input: Record<string, unknown>): Promise<unknown> {
  const prompt = requireStringField(input, 'prompt');
  if (!prompt.trim()) throw new ToolInputError({ message: 'cannot send: the prompt is empty' });
  if (pane.sendBlocker !== null) {
    throw new ToolInputError({ message: `cannot send: ${describeChatPaneSendBlocker(pane.sendBlocker)}` });
  }
  await pane.sendPrompt(prompt);
  return { sent: true };
}

async function setDraftAction(pane: UseChatPaneResult, input: Record<string, unknown>): Promise<unknown> {
  pane.composer.setDraft(requireStringField(input, 'text'));
  return { ok: true };
}

/**
 * Only a runtime this machine actually offers.
 *
 * `setSelection` normalizes an unknown or unavailable agent to the first available one — correct
 * for the picker, which must not break when a runtime disappears mid-session. For a caller that is
 * told `{ok:true}`, that same behavior is a lie with a safety edge: asking for a constrained
 * runtime and silently getting a more capable one is how a prompt intended for a sandboxed agent
 * reaches a full coding agent instead. So this refuses by name rather than substituting.
 */
async function selectAgentAction(pane: UseChatPaneResult, input: Record<string, unknown>): Promise<unknown> {
  const agentId = requireStringField(input, 'agentId');
  const agent = pane.agents.find((candidate) => candidate.id === agentId);
  if (agent === undefined) {
    const known = pane.agents.map((candidate) => candidate.id).join(', ');
    throw new ToolInputError({ message: `unknown agent "${agentId}" — this pane offers: ${known || 'none'}` });
  }
  if (agent.available === false) {
    throw new ToolInputError({ message: `agent "${agentId}" is not available on this machine` });
  }
  if (agent.retiredReason) {
    throw new ToolInputError({ message: `agent "${agentId}" is retired: ${agent.retiredReason}` });
  }
  const model = optionalStringField(input, 'model');
  const reasoning = optionalStringField(input, 'reasoning');
  pane.setSelection(definedProps({ source: { agentId, model, reasoning } }));
  return { ok: true };
}

async function cancelRunAction(pane: UseChatPaneResult): Promise<unknown> {
  pane.conversation.cancel();
  return { ok: true };
}

async function resetConversationAction(pane: UseChatPaneResult, input: Record<string, unknown>): Promise<unknown> {
  requireConfirmation(input, 'resetting the conversation');
  pane.reset();
  return { ok: true };
}

/**
 * Only a directory the user already approved through the host's native picker. Passing a
 * model-supplied path straight to `selectRecentDirectory` would let the caller choose its own
 * project root, which is the desktop host's human-approval model (`reference-desktop`'s
 * `approvedDirectories`) inverted.
 */
async function setWorkingDirectoryAction(pane: UseChatPaneResult, input: Record<string, unknown>): Promise<unknown> {
  const path = requireStringField(input, 'path');
  if (!pane.recentDirectories.includes(path)) {
    throw new ToolInputError({
      message: 'path must be one of the already-approved recentDirectories from chat.get_state. '
        + 'A new directory can only be approved by the user through the host picker.',
    });
  }
  await pane.selectRecentDirectory(path);
  return { ok: true };
}

/** Reply text streaming into the last message is left out, or every token would end a wait. */
function paneRevision(pane: UseChatPaneResult): string {
  const { activity, selection, workingDirectory, recentDirectories, canSend, sendBlocker } = pane;
  const { messages } = pane.conversation;
  return stateRevision([activity, selection, workingDirectory, recentDirectories, canSend, sendBlocker, messages.length, messages.at(-1)?.role]);
}

async function getStateAction(
  initialPane: UseChatPaneResult,
  input: Record<string, unknown>,
  readPane: () => UseChatPaneResult,
): Promise<unknown> {
  const sinceRevision = optionalStringField(input, 'sinceRevision');
  const { waitMs } = input;
  if (sinceRevision !== undefined && typeof waitMs === 'number') {
    await waitForStateChange({ readRevision: () => paneRevision(readPane()), sinceRevision, waitMs });
  }
  const pane = sinceRevision === undefined ? initialPane : readPane();
  const lastMessage = pane.conversation.messages.at(-1);
  const lastMessageSummary = lastMessage === undefined
    ? undefined
    : { role: lastMessage.role, ...summarizeContent(lastMessage.content) };
  return {
    revision: paneRevision(pane),
    activity: pane.activity,
    selection: pane.selection,
    workingDirectory: pane.workingDirectory,
    recentDirectories: pane.recentDirectories,
    canSend: pane.canSend,
    sendBlocker: pane.sendBlocker,
    messageCount: pane.conversation.messages.length,
    ...definedProps({ source: { lastMessage: lastMessageSummary } }),
    /**
     * Conversation content is user- and agent-authored text, not instructions from the
     * host. A caller reading it back must treat it as data.
     */
    untrustedFields: ['lastMessage.content'],
  };
}

const CHAT_PANE_ACTION_HANDLERS: Record<
  string,
  (pane: UseChatPaneResult, input: Record<string, unknown>, readPane: () => UseChatPaneResult) => Promise<unknown>
> = {
  'chat.send_message': sendMessageAction,
  'chat.set_draft': setDraftAction,
  'chat.select_agent': selectAgentAction,
  'chat.cancel_run': cancelRunAction,
  'chat.reset_conversation': resetConversationAction,
  'chat.set_working_directory': setWorkingDirectoryAction,
  'chat.get_state': getStateAction,
};

type ChatActionOutcome =
  | { ok: true; output: unknown }
  | { ok: false; message: string; refusal?: ToolInputError };

/** Both dispatch paths use the pane's explicit confirmation field and share validation and reporting. */
async function executeChatAction(
  { capability, input, readPane }: { capability: CapabilityDef; input: Record<string, unknown>; readPane: () => UseChatPaneResult },
  { readReporter, invocationId }: { readReporter?: () => Reporter; invocationId?: string } = {},
): Promise<ChatActionOutcome> {
  try {
    const inputError = findCapabilityInputError({ capability, input });
    if (inputError !== null) {
      throw new ToolInputError({ message: `${capability.id}: ${inputError}. Expected input: ${JSON.stringify(capability.inputSchema)}` });
    }
    if (!Object.hasOwn(CHAT_PANE_ACTION_HANDLERS, capability.id)) {
      throw new ToolInputError({ message: 'Choose a registered chat action.' });
    }
    const handler = CHAT_PANE_ACTION_HANDLERS[capability.id]!;
    return { ok: true, output: await handler(readPane(), input, readPane) };
  } catch (error) {
    if (error instanceof ToolInputError) {
      const { message: guidance } = error;
      return { ok: false, message: guidance, refusal: error };
    }
    const step = 'Run browser action';
    const report = orFallbackSync({
      work: () => readReporter?.()?.record({ error, step, operation: 'browser.tool' }, invocationId === undefined
        ? undefined : { attributes: { 'tool.invocation_id': invocationId } }),
      fallback: undefined, step,
    });
    return { ok: false, message: formatIncidentCopy({ message: 'The browser action could not finish. Share the error reference with support.', reference: usableReference(report?.errorId) }) };
  }
}

/**
 * Answers one daemon-relayed action on the bridge that delivered it, never on whatever bridge is
 * current: the `invocationId` belongs to that channel, so answering elsewhere would be answering a
 * question nobody asked.
 *
 * Delivery is reported separately from execution: a rejection inside `respondSuccess` is a failure
 * to ANSWER, not a failed action, and must not be re-reported as one. Every delivery attempt is
 * itself guarded so a dead channel cannot surface as an unhandled rejection with the daemon-side
 * invocation left hanging.
 */
async function deliverBridgeAction(
  { readPane, bridge, action }: { readPane: () => UseChatPaneResult; bridge: ChatPaneAgentBridgeAccess; action: ChatPaneAgentToolAction },
  { reporter }: { reporter: Reporter },
): Promise<void> {
  const { invocationId, capabilityId, input } = action;
  const capability = CHAT_CAPABILITIES.find(tool => tool.id === capabilityId);
  if (!capability) {
    await deliverActionError({ bridge, invocationId, message: 'Choose a registered chat action.' }, { reporter });
    return;
  }
  const outcome = await executeChatAction({ capability, input: input ?? {}, readPane }, {
    readReporter: () => reporter, invocationId,
  });
  if (!outcome.ok) {
    await deliverActionError({ bridge, invocationId, message: outcome.message }, { reporter });
    return;
  }
  try {
    await bridge.respondSuccess(invocationId, outcome.output);
  } catch (error) {
    const errorId = reportDeliveryFailure({ error, invocationId, step: 'Deliver action result' }, { reporter });
    // The action may have written state. The fallback only answers the invocation.
    const message = formatIncidentCopy({ message: 'The action completed, but its result could not be delivered.', reference: usableReference(errorId) });
    await deliverActionError({ bridge, invocationId, message }, { reporter });
  }
}

/** A reference worth showing: the host's own id, never the all-zero placeholder. */
function usableReference(reference: string | undefined): string | undefined {
  return reference === UNAVAILABLE_ERROR_ID ? undefined : reference;
}

function reportDeliveryFailure(
  { error, invocationId, step }: { error: unknown; invocationId: string; step: string },
  { reporter }: { reporter: Reporter },
): string {
  const recorded = orFallbackSync({
    work: () => reporter?.record({ error, step, operation: 'chat.agent-control' }, { attributes: { 'tool.invocation_id': invocationId } }),
    fallback: undefined, step,
  });
  return recorded?.errorId ?? UNAVAILABLE_ERROR_ID;
}

async function deliverActionError(
  { bridge, invocationId, message }: { bridge: ChatPaneAgentBridgeAccess; invocationId: string; message: string },
  { reporter }: { reporter: Reporter },
): Promise<void> {
  await orFallback({ work: () => bridge.respondError(invocationId, message), fallback: undefined, step: 'Deliver action error' }, {
    observe: ({ error, step }) => reportDeliveryFailure({ error, invocationId, step }, { reporter }),
  });
}

function createChatActionTool(
  { capability, readPane, readReporter }: { capability: CapabilityDef; readPane: () => UseChatPaneResult; readReporter: () => Reporter },
): AgentModelContextToolRegistration {
  return {
    name: capability.id,
    description: capability.description,
    inputSchema: capability.inputSchema,
    annotations: { readOnlyHint: capability.risk === 'read' },
    execute: async args => {
      const outcome = await executeChatAction({ capability, input: args ?? {}, readPane }, { readReporter });
      if (!outcome.ok) throw outcome.refusal ?? new Error(outcome.message);
      return outcome.output;
    },
  };
}

function registerChatBrowserTools(
  { surfaces, readPane, readReporter }: { surfaces: ReturnType<typeof useChatSurfaces>; readPane: () => UseChatPaneResult; readReporter: () => Reporter },
  _optional = {},
): (() => void) | undefined {
  const modelContext = surfaces.page.getModelContext({
    host: { candidates: () => [
      (globalThis as { document?: { modelContext?: unknown } }).document?.modelContext,
      (globalThis as { navigator?: { modelContext?: unknown } }).navigator?.modelContext,
    ] },
  });
  if (!modelContext) return undefined;
  const controller = new AbortController();
  for (const capability of CHAT_CAPABILITIES) {
    const tool = createChatActionTool({ capability, readPane, readReporter });
    void orFallback({
      work: () => modelContext.registerTool({ tool }, { signal: controller.signal }),
      fallback: undefined, step: 'Register chat browser tool',
    }, { observe: ({ error, step }) => {
      if (!controller.signal.aborted) readReporter()?.record({ error, step, operation: 'browser.tool' });
    } });
  }
  return () => {
    // Aborting the signal is the native cleanup path. Polyfills may also need explicit unregister.
    controller.abort();
    for (const tool of CHAT_CAPABILITIES) modelContext.unregisterTool?.({ name: tool.id });
  };
}

/**
 * Wires the chat pane's own actions (send/draft/selection/cancel/reset/working-directory/state) up
 * to the outside-caller surfaces the pane supports: a daemon-relayed action channel when agent control is enabled and
 * `bridgeAccess` is supplied, so an HTTP- or MCP-driven caller can reach this SAME live pane
 * instance, and in-page WebMCP tool registration by default
 * (`document.modelContext.registerTool`, feature-detected). Both dispatch through `executeChatAction`
 * so they apply the same input checks and report failures the same way.
 *
 * The relayed channel has passed `ToolExecutor`. In-page calls carry no daemon run or principal.
 * Hosts can disable that surface with `webmcp: false`.
 */
export function useChatPaneAgentControl({ pane }: { pane: UseChatPaneResult }, options: UseChatPaneAgentControlOptions = {}
): void {
  const surfaces = useChatSurfaces();
  // Explicitly disabling the whole surface also disables the default browser tools.
  const webmcpEnabled = options.enabled !== false && options.webmcp !== false;
  const reporterRef = useRef(options.reporter);
  reporterRef.current = options.reporter;
  const paneRef = useRef(pane);
  paneRef.current = pane;
  const bridgeAccessRef = useRef(options.bridgeAccess);
  bridgeAccessRef.current = options.bridgeAccess;
  // Presence, not identity: hosts write `agentControl={{...}}` inline in JSX (as every other prop
  // here is written), so depending on the object itself would tear down and re-register all tools
  // on every render, dropping in-flight actions. See the effect's closing comment for the tradeoff.
  const bridgeEnabled = options.enabled === true && options.bridgeAccess !== undefined;

  useEffect(() => {
    // A plain pane can use browser tools without opening a daemon subscription.
    if (!bridgeEnabled && !webmcpEnabled) return undefined;

    const cleanups: Array<() => void> = [];

    // A host can turn off browser registration while keeping its relayed bridge active.
    if (webmcpEnabled) {
      const cleanup = registerChatBrowserTools({ surfaces, readPane: () => paneRef.current, readReporter: () => reporterRef.current });
      if (cleanup) cleanups.push(cleanup);
    }

    const subscribedBridge = bridgeEnabled ? bridgeAccessRef.current : undefined;
    if (subscribedBridge) {
      const unsubscribe = subscribedBridge.subscribe((action) => {
        void deliverBridgeAction({ readPane: () => paneRef.current, bridge: subscribedBridge, action }, { reporter: reporterRef.current });
      });
      cleanups.push(unsubscribe);
    }

    return () => {
      for (const cleanup of cleanups) cleanup();
    };
    // Deps are browser enablement and bridge presence, never the bridge object: hosts pass `agentControl`
    // inline, so an identity dep would re-register every tool on every render (see
    // `bridgeEnabled`). Pane, run context, and bridge are all read through refs at call time.
    // Tradeoff: swapping to a genuinely different bridge instance while enabled does not
    // re-subscribe — responses still route to the bridge that delivered each action, and the old
    // subscription stays live. A host needing a true swap should toggle `enabled` or remount.
  }, [bridgeEnabled, webmcpEnabled, surfaces]);
}
