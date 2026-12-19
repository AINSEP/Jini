import type { ToolMetadataById } from '@jini-ai/core';

/** Discovery and read approval for the generic history tools, shared with host projections. */
export const assistantHistoryToolMetadata = {
  assistant_chats_list: {
    title: 'Find earlier conversations',
    search: { keywords: 'previous earlier interrupted chat conversation history search resume continue what we were doing',
      queries: ['I had to start a new chat. Can you find what we were doing?', 'Find my previous conversation.', 'Search my earlier chats for the January content plan.'] },
    approval: { class: 'read', confirmation: 'direct' },
  },
  assistant_chat_read: {
    title: 'Read a chat transcript',
    search: { keywords: 'read previous chat transcript history tail messages resume interrupted continue conversation',
      queries: ['Read the last messages from the chat I selected.', 'Open the transcript from this conversation id.', 'Continue reading the next page of this saved chat.'] },
    approval: { class: 'read', confirmation: 'direct' },
  },
} as const satisfies ToolMetadataById;

