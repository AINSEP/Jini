/** Parse and bound one inbound AG-UI run request (`RunAgentInput`) for a host route.
 * Pure: the history bound and the id generator are host inputs, so no host default or Node
 * built-in lives here. The route that calls this owns authentication and the HTTP answer. */

import { isRecord } from '@jini-ai/core/records';

/** One history turn a run may carry: only user and assistant text survives parsing. */
export interface AgUiChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** A validated run request. `threadId`, `runId` and `requestId` are always present; the three
 *  forwarded fields are `undefined` when the caller sent none or sent a malformed one. */
export interface AgUiRunInput {
  frontendBindToken: string | undefined;
  frontendTabId: string | undefined;
  threadId: string;
  runId: string;
  requestId: string;
  agentId: string | undefined;
  messages: AgUiChatMessage[];
  secretRedacted: boolean;
}

/** The raw request body: every field is untrusted until parsed here. */
export interface AgUiRunBody {
  threadId?: unknown;
  runId?: unknown;
  messages?: unknown;
  forwardedProps?: unknown;
}

/** Mints the ids a caller left out. The host injects it, so tests pin ids and this file stays universal. */
interface AgUiRunIdPort {
  newId(): string;
}

/** Validates one raw history entry, same fail-soft posture as `resolveAgUiMessages`'s own doc:
 *  `null` for anything malformed rather than throwing, since history is passive background context,
 *  not something the caller just authored this instant. Split out of `resolveAgUiMessages` so the
 *  per-entry branching is scored in this function's own complexity budget, not the loop's. */
function parseAgUiMessage({ entry }: { entry: unknown }, _optional: Record<string, never> = {}): AgUiChatMessage | null {
  const holder = { value: entry };
  if (!isRecord(holder)) return null;
  const message = holder.value;
  const role = message.role === 'user' || message.role === 'assistant' ? message.role : null;
  const content = typeof message.content === 'string' ? message.content : null;
  if (role === null || content === null || content.length === 0) return null;
  return { role, content };
}

/** Validates and bounds the client-supplied `messages` array: malformed entries are dropped, not
 *  refused (history is passive background context, not something the caller just authored this
 *  instant), and only the trailing `maxHistoryMessages` are kept. The bound is the host's: each turn
 *  re-sends its whole history, so an unbounded one makes every later message in a long chat more
 *  expensive than the last.
 *  @complexity O(h) time and space in the supplied history. */
export function resolveAgUiMessages(
  { raw, maxHistoryMessages }: { raw: unknown; maxHistoryMessages: number },
  _optional: Record<string, never> = {},
): AgUiChatMessage[] {
  if (!Array.isArray(raw)) return [];
  const messages: AgUiChatMessage[] = [];
  for (const entry of raw) {
    const message = parseAgUiMessage({ entry });
    if (message) messages.push(message);
  }
  return messages.slice(-maxHistoryMessages);
}

/** `value` when it's a non-empty string, else `undefined` — the shared shape behind `threadId`,
 *  `runId`, and `agentId`'s "caller-supplied or minted" resolution below. */
function resolveNonEmptyString({ value }: { value: unknown }, _optional: Record<string, never> = {}): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Validates and normalizes one AG-UI run request body, or `null` when it fails the one hard
 *  requirement: a non-empty `messages` array ending in a user turn. A caller-supplied `threadId` /
 *  `runId` is echoed as given (AG-UI expects the caller to own them); an absent or empty one is
 *  minted so a well-formed-but-partial request still gets a coherent stream. Ids are minted in the
 *  order thread, run, request.
 * @complexity O(h) time and space in the supplied history; attachment fields are constant work. */
export function resolveAgUiRunInput(
  { body, maxHistoryMessages, ids }: { body: AgUiRunBody; maxHistoryMessages: number; ids: AgUiRunIdPort },
  _optional: Record<string, never> = {},
): AgUiRunInput | null {
  const messages = resolveAgUiMessages({ raw: body.messages, maxHistoryMessages });
  if (messages.length === 0 || messages[messages.length - 1]?.role !== 'user') return null;
  const holder = { value: body.forwardedProps };
  const forwarded: Record<string, unknown> = isRecord(holder) ? holder.value : {};
  return {
    threadId: resolveNonEmptyString({ value: body.threadId }) ?? ids.newId(),
    runId: resolveNonEmptyString({ value: body.runId }) ?? ids.newId(),
    requestId: ids.newId(),
    agentId: resolveNonEmptyString({ value: forwarded.agentId }),
    frontendBindToken: boundedString(forwarded.frontendBindToken, 256) ? forwarded.frontendBindToken : undefined,
    frontendTabId: boundedString(forwarded.frontendTabId, 256) ? forwarded.frontendTabId : undefined,
    secretRedacted: forwarded.secretRedacted === true,
    messages,
  };
}

const LAUNCH_KEYS = ['attachmentIds', 'pluginRefIds', 'model', 'reasoning', 'pageContext', 'folders', 'agentPluginState'] as const;
type LaunchKey = typeof LAUNCH_KEYS[number];

export interface AgUiLaunchFields<PageContext> {
  readonly attachmentIds?: readonly string[];
  readonly pluginRefIds?: readonly string[];
  readonly model?: string;
  readonly reasoning?: string;
  readonly pageContext?: PageContext | undefined;
  readonly folders?: unknown;
  readonly agentPluginState?: unknown;
}

/** Put only portable launch fields on the durable wire, without copying authority. */
export function projectAgUiLaunchFields(
  { contextRef }: { contextRef: Record<string, unknown> }, _optional: Record<string, never> = {},
): Partial<Record<LaunchKey, unknown>> {
  const fields: Partial<Record<LaunchKey, unknown>> = {};
  for (const key of LAUNCH_KEYS) {
    if (Object.hasOwn(contextRef, key) && contextRef[key] !== undefined) fields[key] = contextRef[key];
  }
  return fields;
}

function boundedString(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max;
}

function readLaunchRefs(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const refs: string[] = [];
  for (const ref of value) {
    if (boundedString(ref, 512)) refs.push(ref);
    if (refs.length === 32) break;
  }
  return refs.length ? refs : undefined;
}

/** Read and bound launch fields while leaving page-context admission to the host. */
export function readAgUiLaunchFields<PageContext>(
  { durable, readPageContext }: { durable: unknown; readPageContext: (required: { value: unknown }) => PageContext | undefined },
  _optional: Record<string, never> = {},
): AgUiLaunchFields<PageContext> {
  if (typeof durable !== 'object' || durable === null) return {};
  const { launch } = durable as { launch?: unknown };
  if (typeof launch !== 'object' || launch === null) return {};
  const raw = projectAgUiLaunchFields({ contextRef: launch as Record<string, unknown> });
  const attachmentIds = readLaunchRefs(raw.attachmentIds);
  const pluginRefIds = readLaunchRefs(raw.pluginRefIds);
  return {
    ...(attachmentIds ? { attachmentIds } : {}),
    ...(pluginRefIds ? { pluginRefIds } : {}),
    ...(boundedString(raw.model, 200) ? { model: raw.model } : {}),
    ...(boundedString(raw.reasoning, 200) ? { reasoning: raw.reasoning } : {}),
    pageContext: readPageContext({ value: raw.pageContext }),
    folders: raw.folders,
    agentPluginState: raw.agentPluginState,
  };
}
