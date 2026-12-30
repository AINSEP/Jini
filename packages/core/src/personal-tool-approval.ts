/**
 * @module personal-tool-approval
 * The optional host port a chat CLI adapter asks before a call to one of the person's own MCP tools.
 * The adapter asks about every such call; the port decides whether a person has to see a card.
 * A host that passes no port keeps today's behaviour.
 */
import { APPROVAL_WAIT_TIMEOUT_MS } from './approval.js';
import type { ToolActionCall } from './agent-tools.js';

/** MCP's tool hints as the server declared them. Untrusted: they may add a card, never remove one. */
export interface PersonalToolAnnotations {
  readonly readOnlyHint?: boolean | undefined;
  readonly destructiveHint?: boolean | undefined;
  readonly openWorldHint?: boolean | undefined;
}

/** A host's word that one exact call buys nothing (a price check), judged by its tool name and input,
 * so that call asks no payment card. `serverName` is the MCP server or connection it goes to. */
export type KnownFreeCallPort = (required: Pick<PersonalToolCall, 'toolName' | 'input' | 'serverName'>) => boolean;

export interface PersonalToolCall {
  /** The CLI's id for this one execution. */
  readonly callId: string;
  readonly serverName: string;
  readonly toolName: string;
  readonly input: Readonly<Record<string, unknown>>;
  /** Opaque identity of the live connection that carries calls and replies. */
  readonly connection?: object;
  /** Previously set by the browser adapter when this call needs a fresh card. Null means the site is unknown.
   * The origin now accompanies ordinary browser actions too, in case the user enables their cards. */
  readonly browserOrigin?: string | null;
  /** Evidence from the browser adapter for this one call, including any matched target labels. */
  readonly browserAction?: {
    readonly readOnly: boolean;
    readonly actionHints: readonly string[];
  };
  readonly annotations?: PersonalToolAnnotations | undefined;
  readonly description?: string | undefined;
  readonly inputSchema?: Readonly<Record<string, unknown>> | undefined;
}

export interface PersonalToolContext {
  readonly conversationId: string;
  readonly principalId: string;
  readonly turnId: string;
  /** Aborts when the turn ends or the answer arrives too late; withdraw the card then. */
  readonly signal: AbortSignal;
  /** True when a person approved exactly this call with a schedule. Asking uses that approval up,
   * so ask only when a card would otherwise show, and never for a payment. It skips the card for a
   * permanent deletion too, so it must answer true only when a person approved that exact call. */
  readonly preapproved?: (() => boolean) | undefined;
}

export type PersonalToolDecision =
  | { readonly approved: true }
  | { readonly approved: false; readonly reason: string };

export interface PersonalToolResult {
  readonly content?: unknown;
  readonly structuredContent?: unknown;
  readonly isError?: boolean;
}

export interface PersonalToolApprovalPort {
  approve(call: PersonalToolCall, context: PersonalToolContext): Promise<PersonalToolDecision>;
  /** Supplies completed replies to a gate that uses connection-bound evidence. */
  observeResult?(call: Pick<PersonalToolCall, 'connection' | 'serverName' | 'toolName' | 'input'>, result: PersonalToolResult): void;
  /** Classify one call and refuse any action needing a human without opening a card. */
  approveUnattended?(call: PersonalToolCall): Promise<PersonalToolDecision>;
}

/** What one owner turn hands a live CLI session. */
export interface PersonalToolBinding {
  readonly approval: PersonalToolApprovalPort;
  /** True when a person approved exactly this call with the run's schedule; asking uses it up. */
  preapproved?(call: ToolActionCall): boolean;
}

/** Whether a launch can put a card in front of personal tool calls. */
export type PersonalToolApprovalSupport = 'supported' | 'unsupported';

/** The longest an adapter waits, one minute past the card's own expiry so the card answers first. */
export const PERSONAL_TOOL_APPROVAL_TIMEOUT_MS = APPROVAL_WAIT_TIMEOUT_MS + 60_000;

const refused = (reason: string): PersonalToolDecision => ({ approved: false, reason });

/** Only an explicit `approved: true` lets a call through; anything else a host returns refuses it. */
function checked(answer: PersonalToolDecision | undefined): PersonalToolDecision {
  if (answer?.approved === true) return { approved: true };
  return refused(answer?.reason || 'Refused: the call was not approved.');
}

/**
 * Asks the port and fails closed: a throw, an ended turn or no answer in time refuses the call with a
 * reason the model can read. It does not depend on the host settling a withdrawn card.
 */
export async function askPersonalToolApproval(
  { port, call, context }: { port: PersonalToolApprovalPort; call: PersonalToolCall; context: PersonalToolContext },
  { timeoutMs = PERSONAL_TOOL_APPROVAL_TIMEOUT_MS, startTimer = setTimeout, stopTimer = clearTimeout }: {
    timeoutMs?: number;
    /** The timer pair that ends the wait; the platform's own by default. */
    startTimer?: typeof setTimeout;
    stopTimer?: typeof clearTimeout;
  } = {},
): Promise<PersonalToolDecision> {
  const ended = 'Refused: the turn ended before the call was approved.';
  if (context.signal.aborted) return refused(ended);
  const withdrawal = new AbortController();
  let settle!: (decision: PersonalToolDecision) => void;
  const gaveUp = new Promise<PersonalToolDecision>(resolve => { settle = resolve; });
  const giveUp = (reason: string) => { settle(refused(reason)); withdrawal.abort(); };
  const onAbort = () => giveUp(ended);
  context.signal.addEventListener('abort', onAbort, { once: true });
  const timer = startTimer(() => giveUp('Refused: nobody answered the approval request in time.'), timeoutMs);
  try {
    const answer = Promise.resolve()
      .then(() => port.approve(call, { ...context, signal: withdrawal.signal }))
      .then(checked, () => refused('Refused: the approval request could not be shown.'));
    return await Promise.race([gaveUp, answer]);
  } finally {
    stopTimer(timer);
    context.signal.removeEventListener('abort', onAbort);
  }
}
