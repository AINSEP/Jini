import {
  askPersonalToolApproval, classifyToolCallApproval, PERSONAL_TOOL_APPROVAL_TIMEOUT_MS, type AgentToolSideEffect,
} from '@jini-ai/core';
import { abortable } from '@jini-ai/core/provider-entry';
import { DEFAULT_APPROVAL_CARDS } from '@jini-ai/core/settings';
import { randomUUID } from 'node:crypto';
import type { AgentHarnessOptions } from './contracts.js';
import { unattendedDelete } from './shell-policy.js';
import { scrubValue } from './stream-redaction.js';

interface ToolCall {
  /** The tool's own name, without the engine's server or host prefix. */
  name: string;
  /** The MCP server the tool came from, or the engine or host that offers it. */
  server: string;
  args: unknown;
  /** What a host tool declares about itself. MCP and plugin tools declare nothing here. */
  sideEffects?: AgentToolSideEffect | undefined;
  /** The tool is from a server the host says it asks about itself. */
  hostGated?: boolean | undefined;
}

export interface ApprovalContext { turnId: string; chatId?: string | undefined; cwd: string; signal: AbortSignal }

const effects = { 'deletes-durable-state': 'destructive', 'spends-money': 'spends-money' } as const;

const cards = { deletion: 'delete', outbound: 'send' } as const;

/** Cards are asked for deleting, paying and sending only, and follow the host's approval card settings. */
function cardFor({ name, args, sideEffects }: ToolCall, options: AgentHarnessOptions): 'delete' | 'spend' | 'send' | undefined {
  const { deletion, spending, outbound } = options.approvalCards ?? DEFAULT_APPROVAL_CARDS;
  const risk = classifyToolCallApproval({
    toolName: name, args, effect: effects[sideEffects as keyof typeof effects],
    connectedTool: !options.tools?.some(tool => tool.name === name),
    settings: { deletion, spending, outbound, access: false, toolChanges: false, browserActions: false },
  });
  if (risk.confirmation === 'none') return undefined;
  if (risk.spends && spending) return 'spend';
  return cards[risk.reason as keyof typeof cards];
}

const unwatched = 'Nobody is watching this run. Use this tool from a chat where someone can approve the action.';

const describe = ({ name, args }: ToolCall, key: string) => scrubValue(`${name} ${JSON.stringify(args)}`, key);

async function askDelete(call: ToolCall, options: AgentHarnessOptions, { turnId, cwd, signal }: ApprovalContext) {
  const port = options.deleteApproval ?? unattendedDelete;
  const answer = await abortable(signal, () => port.requestApproval(
    { mode: 'raw-command', command: describe(call, options.apiKey), cwd, reason: 'This tool call deletes data' },
    { turnId, workspaceRoot: cwd, signal },
  ));
  return answer.approved && !answer.expired ? undefined : answer.reason ?? 'The deletion was not approved.';
}

async function askSpend(call: ToolCall, options: AgentHarnessOptions, { turnId, signal }: ApprovalContext) {
  const { spendApproval } = options;
  if (!spendApproval) return unwatched;
  const approved = await abortable(signal, () => spendApproval(
    { toolId: call.name, summary: describe(call, options.apiKey), runId: turnId, signal },
  ));
  return approved ? undefined : 'The payment was not approved.';
}

/** The same question, asked the same way, as for the person's own tools in a CLI chat. */
async function askSend(call: ToolCall, options: AgentHarnessOptions, { turnId, chatId, signal }: ApprovalContext) {
  const port = options.personalToolApproval;
  if (!port) return unwatched;
  const input = scrubValue(call.args ?? {}, options.apiKey) as Record<string, unknown>;
  const answer = await askPersonalToolApproval({
    port, call: { callId: randomUUID(), serverName: call.server, toolName: call.name, input },
    context: { conversationId: chatId ?? turnId, principalId: options.principalId ?? '', turnId, signal },
  });
  return answer.approved ? undefined : answer.reason;
}

const asks = { delete: askDelete, spend: askSpend, send: askSend };

/** Jini's card, unless the host gates the tool itself, or else the one the host's policy adds. */
async function cardWithPolicy(call: ToolCall, options: AgentHarnessOptions, { turnId, chatId, cwd }: ApprovalContext) {
  return (call.hostGated ? undefined : cardFor(call, options)) ?? await options.approvalPolicy?.(
    { name: call.name, server: call.server, args: call.args, sideEffects: call.sideEffects }, { turnId, chatId, cwd },
  );
}

/** Why a tool call must not run, after asking the person where a card is due. */
export async function reviewToolCall(call: ToolCall, options: AgentHarnessOptions, context: ApprovalContext): Promise<string | undefined> {
  let card: Awaited<ReturnType<typeof cardWithPolicy>>;
  try {
    card = await abortable(context.signal, async () => cardWithPolicy(call, options, context));
  } catch (error) {
    if (context.signal.aborted) throw error;
    // Running a call the host's rules never saw would be worse than refusing it.
    return 'The approval policy could not be checked, so the tool was not run.';
  }
  if (!card) return undefined;
  const signal = AbortSignal.any([context.signal, AbortSignal.timeout(PERSONAL_TOOL_APPROVAL_TIMEOUT_MS)]);
  return asks[card](call, options, { ...context, signal });
}
