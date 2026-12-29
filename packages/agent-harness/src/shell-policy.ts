import type { DeleteApprovalPort } from '@jini-ai/core/contracts/agents/live-chat-session';

export const unattendedDelete: DeleteApprovalPort = {
  async requestApproval() {
    return { approved: false, reason: 'Nobody is watching this run. Delete from a chat where someone can approve the action.' };
  },
};
