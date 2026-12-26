/**
 * @module unasked-personal-tools
 * The status of an answer that can not show approval cards. It says what then happens to the person's
 * own tools, with a stable code as the label.
 */
import type { AcpPersonalServer } from './acp-personal-tools.js';

/**
 * `servers` are those the launch added `ask` rules for. The rules stay in the environment of a
 * one-shot run, which has nobody to ask and refuses those calls. `agentName` is the CLI's display name.
 */
export function unaskedPersonalToolsStatus({ agentName, servers }: { agentName: string; servers?: readonly AcpPersonalServer[] | undefined }) {
  return servers?.length
    ? { type: 'status' as const, label: 'personal_tool_approval_refused',
      detail: `This answer can not show approval cards, so your own tools that need approval are refused in this mode. Tools your ${agentName} permission rules already allow still run.` }
    : { type: 'status' as const, label: 'personal_tool_approval_unsupported',
      detail: 'This answer can not ask before your own tools spend, post, send or delete. They run under the agent\'s usual permissions.' };
}

/** The status of an answer whose agent could not be started in a way that holds its deletes. */
export function unaskedDeletesStatus() {
  return { type: 'status' as const, label: 'native_delete_approval_unsupported',
    detail: 'Delete approval is not active for this answer. The agent\'s shell commands and file tools can delete files and folders without asking you first. Its usual permission rules still apply.' };
}
