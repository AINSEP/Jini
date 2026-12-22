/**
 * @module unasked-personal-tools
 * The status of an answer that can not show approval cards. It says what then happens to the person's
 * own tools, with a stable code as the label.
 */
import type { AcpPersonalServer } from './acp-personal-tools.js';

/**
 * `servers` are those the launch added `ask` rules for (OpenCode). The rules stay in the environment
 * of `opencode run`, which has nobody to ask and refuses those calls.
 */
export function unaskedPersonalToolsStatus({ servers }: { servers?: readonly AcpPersonalServer[] | undefined }) {
  return servers?.length
    ? { type: 'status' as const, label: 'personal_tool_approval_refused',
      detail: 'This answer can not show approval cards, so your own tools that need approval are refused in this mode. Tools your OpenCode permission rules already allow still run.' }
    : { type: 'status' as const, label: 'personal_tool_approval_unsupported',
      detail: 'This answer can not ask before your own tools spend, post, send or delete. They run under the agent\'s usual permissions.' };
}
