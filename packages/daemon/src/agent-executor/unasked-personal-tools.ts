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

/** Why a run was refused for want of the delete approval card, and how the user can allow it anyway.
 * `cause` is a plain sentence fragment without a final period. */
export function deleteCardRefusalMessage({ agentName, cause }: { agentName: string; cause: string }) {
  return `This message was not run. ${agentName} could not be started in a way that asks you before it deletes files, so it could have deleted without asking. `
    + `Cause: ${cause}. To run without the approval card instead, turn on `
    + '"Let the AI delete without asking when the delete approval card cannot be shown" in the assistant\'s Agent behavior settings.';
}

/** The status of an answer whose agent could not fully turn off what the person switched off. */
export function capabilityLimitsStatus({ notice }: { notice: string }) {
  return { type: 'status' as const, label: 'native_capability_limit_partial', detail: notice };
}

/** The status of an answer whose agent could not be started in a way that holds its deletes. */
export function unaskedDeletesStatus() {
  return { type: 'status' as const, label: 'native_delete_approval_unsupported',
    detail: 'Delete approval is not active for this answer, as your settings allow. The agent\'s shell commands and file tools can delete files and folders without asking you first. Its usual permission rules still apply.' };
}
