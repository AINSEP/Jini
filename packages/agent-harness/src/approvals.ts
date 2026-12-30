import {
  classifyToolCallApproval, PERSONAL_TOOL_APPROVAL_TIMEOUT_MS, type AgentToolSideEffect,
} from '@jini-ai/core';
import { abortable } from '@jini-ai/core/provider-entry';
import { DEFAULT_APPROVAL_CARDS } from '@jini-ai/core/settings';
import type { AgentHarnessOptions } from './contracts.js';
import { unattendedDelete } from './shell-policy.js';
import { scrubValue } from './stream-redaction.js';

export interface ToolCall {
  /** The tool's own name, without the engine's server or host prefix. */
  name: string;
  args: unknown;
  /** What a host tool declares about itself. MCP and plugin tools declare nothing here. */
  sideEffects?: AgentToolSideEffect | undefined;
}

export interface ApprovalContext { turnId: string; cwd: string; signal: AbortSignal }

const effects = { 'deletes-durable-state': 'destructive', 'spends-money': 'spends-money' } as const;

/** Cards are asked for deleting and paying only, and follow the host's approval card settings. */
function cardFor({ name, args, sideEffects }: ToolCall, options: AgentHarnessOptions): 'delete' | 'spend' | undefined {
  const { deletion, spending } = options.approvalCards ?? DEFAULT_APPROVAL_CARDS;
  const risk = classifyToolCallApproval({
    toolName: name, args, effect: effects[sideEffects as keyof typeof effects],
    settings: { deletion, spending, outbound: false, access: false, toolChanges: false, browserActions: false },
  });
  if (risk.confirmation === 'none') return undefined;
  if (risk.spends && spending) return 'spend';
  return risk.reason === 'deletion' ? 'delete' : undefined;
}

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
  if (!spendApproval) return 'Nobody is watching this run. Use this tool from a chat where someone can approve the action.';
  const approved = await abortable(signal, () => spendApproval(
    { toolId: call.name, summary: describe(call, options.apiKey), runId: turnId, signal },
  ));
  return approved ? undefined : 'The payment was not approved.';
}

/** Why a tool call must not run, after asking the person where a card is due. */
export async function reviewToolCall(call: ToolCall, options: AgentHarnessOptions, context: ApprovalContext): Promise<string | undefined> {
  const card = cardFor(call, options);
  if (!card) return undefined;
  const signal = AbortSignal.any([context.signal, AbortSignal.timeout(PERSONAL_TOOL_APPROVAL_TIMEOUT_MS)]);
  return (card === 'spend' ? askSpend : askDelete)(call, options, { ...context, signal });
}
