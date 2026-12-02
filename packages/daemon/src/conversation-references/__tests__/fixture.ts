import { vi } from 'vitest';
import {
  createConversationReferences, createInMemoryReferenceGrantStore,
  type ConversationReference, type ReferenceScope, type ConversationReferencePorts,
} from '../index.js';

export const scope: ReferenceScope = { principalId: 'owner', conversationId: 'chat-a' };
export const reference: ConversationReference = { kind: 'library-file', id: 'file-1', revision: 'v1' };

export function fixture(_required = {}, _optional = {}) {
  let sequence = 0;
  const store = createInMemoryReferenceGrantStore({});
  const verifySelection = vi.fn<ConversationReferencePorts['verifySelection']>(async () => ({ reference: { ...reference }, title: 'Earlier file' }));
  const read = vi.fn<ConversationReferencePorts['read']>(async () => ({
    reference: { ...reference }, title: 'Earlier file', text: 'Review this content', href: '/library/file-1',
  }));
  const references = createConversationReferences({ store, verifySelection, read,
    mintId: () => `grant-${++sequence}`, now: () => 42 });
  const issue = () => references.issue({ scope, selectionId: 'host-picker-receipt' });
  return { store, verifySelection, read, references, issue };
}
