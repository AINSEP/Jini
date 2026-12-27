import { draftOriginAfterWrite, type ChatMessageOrigin } from '../../core/message-origin.js';
import { readCachedDraft, readCachedDraftOrigin, readCachedDraftProvenance } from './composer-draft-cache.js';
import type { UseComposerOptions } from './useComposer.js';

export interface ComposerDraftSnapshot {
  readonly draft: string;
  readonly origin: ChatMessageOrigin;
  /** One mark per UTF-16 code unit: external (0), typed (1), or other person-authored text (2). */
  readonly typed: string;
}

/**
 * Synchronous access to the host's durable draft records, scoped to the authenticated principal
 * before use. Use an atomic replacement for each conversation and report failed writes by throwing.
 * The host must verify its record source. Browser storage and unverified transport payloads cannot
 * supply positive authorship claims.
 */
export interface TrustedComposerDraftStorage {
  read(required: { conversationId: string }): ComposerDraftSnapshot | null;
  write(required: { conversationId: string; value: ComposerDraftSnapshot | null }): void;
}

function validatedSnapshot(snapshot: ComposerDraftSnapshot): ComposerDraftSnapshot {
  const { draft, origin, typed } = snapshot;
  // A partial or legacy mask carries no claim. Preserve the words for recovery.
  const valid = typeof typed === 'string' && typed.length === draft.length && /^[012]*$/u.test(typed);
  return { draft, origin: origin === 'composer' ? origin : 'programmatic', typed: valid ? typed : '' };
}

function readTrustedDraft(conversationId: string | null | undefined, storage: TrustedComposerDraftStorage | undefined) {
  if (!conversationId || !storage) return null;
  try {
    const snapshot = storage.read({ conversationId });
    return typeof snapshot?.draft === 'string' ? validatedSnapshot(snapshot) : null;
  } catch {
    // The browser cache can still recover text while the host store is unavailable.
    return null;
  }
}

export function writeTrustedDraft(conversationId: string | null | undefined, storage: TrustedComposerDraftStorage | undefined, snapshot: ComposerDraftSnapshot): boolean {
  if (!conversationId || !storage) return true;
  try {
    storage.write({ conversationId, value: snapshot.draft.trim() === '' ? null : snapshot });
    return true;
  } catch {
    // Returning false lets the release check keep the current guest and retry the durable write.
    return false;
  }
}

export function readConversationDraft(conversationId: string | null | undefined, storage: TrustedComposerDraftStorage | undefined): ComposerDraftSnapshot | null {
  return readTrustedDraft(conversationId, storage) ?? readBrowserDraft(conversationId);
}

function readBrowserDraft(conversationId: string | null | undefined): ComposerDraftSnapshot | null {
  const draft = readCachedDraft({ conversationId });
  // Browser storage drops the mask on reload. The memory cache can still vouch for its live edits.
  if (draft === null) return null;
  return { draft, origin: readCachedDraftOrigin({ conversationId }), typed: readCachedDraftProvenance({ conversationId }) };
}

export function readInitialDraft({ options }: { options: UseComposerOptions }): ComposerDraftSnapshot {
  const { conversationId, openingDraft, draftStorage, initialDraft } = options;
  if (openingDraft?.text) return openingDraft.text;
  const cached = readBrowserDraft(conversationId);
  const durable = readTrustedDraft(conversationId, draftStorage);
  const saved = durable ?? cached;
  const draft = initialDraft ?? durable?.draft ?? options.persistence?.read() ?? cached?.draft ?? '';
  // Explicit input and legacy host text carry no claims from a different snapshot.
  if (initialDraft === undefined && saved?.draft === draft) return saved;
  return { draft, origin: draftOriginAfterWrite({ next: draft, written: 'programmatic' }), typed: '' };
}
