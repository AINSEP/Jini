/**
 * @module useComposer
 *
 * Owns the composer's draft text, staged attachments, `@`-mention popover
 * state, and the selected agent/model/sessionMode. Per
 * `ADS-memory/reports/jini-port/recon/r4b-webui-design.md` §4: attachments reach the host
 * only through `ProjectContextValue.uploadFiles`/`ComposerSlots`; no direct
 * provider import. Draft persistence (OD's `ComposerDraftPort`,
 * localStorage-backed) is likewise injectable, not hard-wired — this hook
 * never touches `localStorage` itself; a host that wants persistence passes
 * `persistence` (falling back to in-memory/no persistence when omitted).
 *
 * Origin pattern: OD's `features/chat-composer/hooks/useComposerDraft.hooks.ts`
 * + `useComposerUpload.hooks.ts` + `useMentionPopover.hooks.ts` (branch
 * `refactor/web-chat-composer-slice-pr`), generalized: the Lexical-editor-ref
 * plumbing and localStorage port are OD/DOM-specific and dropped; the
 * draft/attachment/mention/agent-selection *state shape* is kept.
 *
 * `conversationId` (when supplied) keys the draft — and, on a change, the staged attachments and
 * mention popover — against `composer-draft-cache.ts`, so whatever was typed comes back on a switch
 * between conversations, on a `ChatPane` remount, and on a full page reload, without leaking into
 * the wrong conversation. That cache is a separate, always-on mechanism from `persistence` above,
 * which stays an opt-in host-owned slot this hook never touches directly and which still wins at
 * mount when a host wires one; the cache needs no host wiring and is what actually fixes the
 * reported data loss (see its module doc). Staged attachments and the mention popover are
 * deliberately NOT cached across a switch (unlike the draft text): they reference an in-flight
 * upload batch, and carrying them into a different conversation risks attaching the wrong files to
 * the wrong thread, so they are cleared instead.
 */
import type { Logger } from '@jini-ai/core/primitives';
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { ChatAttachment, ChatMessage } from '../../core/index.js';
import type { ComposerHistoryStoragePort } from '../../core/composer-history.js';
import { draftProvenance, editDraftProvenance, restoredDraftProvenance } from './composer-draft-provenance.js';
import { draftOriginAfterWrite, type ChatInputProvenance, type ChatMessageOrigin } from '../../core/message-origin.js';
import { useComposerHistory, type ComposerHistoryController } from './useComposerHistory.hooks.js';
import {
  readCachedFolders,
  writeCachedFolders,
  readCachedAttachments,
  readCachedDraft,
  readCachedDraftOrigin,
  readCachedDraftProvenance,
  rememberCachedDraft,
  writeCachedAttachments,
  writeCachedAttachmentBatchId,
  writeCachedDraft,
} from './composer-draft-cache.js';
import type { OpeningComposerDraft } from './opening-composer-draft.js';
import { cacheAttachmentPreviewSource } from './attachment-preview-cache.js';
import type { AgentSelection, ComposerSlots, MentionResult, ProjectContextValue } from '../slots.js';

export interface ComposerDraftPersistence {
  read: () => string | null;
  write: (draft: string) => void;
}

export interface UseComposerOptions {
  initialDraft?: string;
  /** Prefer typing in the opening pane over a cached draft when its remembered ID arrives. */
  keepDraftOnInitialRestore?: boolean;
  openingDraft?: OpeningComposerDraft;
  hasPendingOpeningUploads?: () => boolean;
  /** This principal's current transcript; only user-role text participates in recall. */
  historyMessages?: readonly ChatMessage[];
  /** Scopes recent prompts across conversations. Hosts with multiple users must supply an id. */
  historyScope?: string;
  historyStorage?: ComposerHistoryStoragePort;
  /** Recall retention; defaults to 100, with existing duplicate collapse. */
  historyCap?: number;
  /** Where recall storage failures go; the console by default. */
  report?: Pick<Logger, 'error'> | undefined;
  initialAgent?: AgentSelection;
  project?: ProjectContextValue;
  composerSlots?: ComposerSlots;
  persistence?: ComposerDraftPersistence;
  /**
   * The active conversation, used to key the per-conversation draft cache (see this module's doc).
   * `null`/absent (an untitled, not-yet-created conversation) opts out of caching entirely — there is
   * nothing to key on yet, and the draft lives only in this hook's own React state until an id
   * exists.
   */
  conversationId?: string | null;
  /**
   * Confirms which of a conversation's previously staged attachments still exist, so a restored
   * draft never shows a chip for a file the host has since garbage-collected — that looks intact and
   * then fails at send, which is worse than not restoring it at all.
   *
   * Receives the cached references and returns the subset still valid (order need not be preserved;
   * an empty array means none survived). A rejection is treated as "none survived" — restoring
   * unverified references is the failure mode this option exists to prevent.
   *
   * **Omitting it disables attachment persistence entirely** — nothing is written and nothing is
   * restored, which is exactly the behavior before this option existed. Only the draft TEXT is
   * persisted then, so a host that cannot answer the liveness question loses nothing and risks
   * nothing. Text and attachments are stored under separate keys and degrade independently.
   *
   * Captured in a ref, so an inline arrow is safe and will not re-run the restore on every render.
   */
  validateAttachments?: (attachments: readonly ChatAttachment[]) => Promise<readonly ChatAttachment[]>;
  /**
   * Where the page-exit signals that flush a pending draft write come from (`pagehide` on the
   * window, `visibilitychange` to hidden on the document). Defaults to the browser's own
   * {@link browserPageLifecycle}; `null` means there is no page to leave (a non-DOM renderer runs
   * effects without `window`), so only unmount, send and switch flush. Captured once at mount.
   */
  pageLifecycle?: ComposerPageLifecycle | null;
}

/** The page-exit event sources {@link useComposer} listens to, injectable so a host or test can supply its own. */
export interface ComposerPageLifecycle {
  readonly window: Pick<Window, 'addEventListener' | 'removeEventListener'>;
  readonly document: Pick<Document, 'addEventListener' | 'removeEventListener' | 'visibilityState'>;
}

/**
 * The real window/document pair, or `null` when this runtime has no `window` — a non-DOM React
 * renderer still runs effects, and subscribing there would throw.
 * @complexity Time/space: O(1).
 */
export function browserPageLifecycle(): ComposerPageLifecycle | null {
  return typeof window === 'undefined' ? null : { window, document };
}

export interface MentionPopoverState {
  open: boolean;
  query: string;
  results: MentionResult[];
}

export interface UseComposerResult {
  draft: string;
  /** Optional for compatibility with host-created composer controllers. */
  history?: ComposerHistoryController;
  /**
   * A write made by code: the draft is `'programmatic'` until it is emptied.
   * `keepOrigin` is only for rewriting the person's own text, such as redacting it before a send:
   * the draft keeps the origin it has. It never upgrades a draft to `'composer'`, and writing into
   * an empty composer is `'programmatic'` with or without it.
   */
  setDraft: (next: string, options?: { keepOrigin?: boolean }) => void;
  /**
   * The person's input in the box: keeps the draft's origin. Pass `source: 'external'` for pasted or
   * dropped text, which stays `'composer'` but is not claimed as typed or own text.
   */
  typeDraft?: (next: string, options?: { source?: 'external' | 'dictation'; caret?: number | undefined; editStart?: number | undefined }) => void;
  readDraftProvenance?: () => ChatInputProvenance;
  /** Puts back text whose origin is already known, such as a refused send. */
  restoreDraft?: (required: { draft: string; origin: ChatMessageOrigin; provenance?: ChatInputProvenance | undefined }) => void;
  /** Code acted on this draft without rewriting it, such as a scripted click on Send. */
  markDraftProgrammatic?: () => void;
  /**
   * Read at send time. `'composer'` means sent from the input box, not that every word was typed; see
   * `readDraftProvenance`. A controller without it counts as `'programmatic'`.
   */
  readDraftOrigin?: () => ChatMessageOrigin;
  folders?: string[];
  addFolders: (input: { folders: readonly string[] }, options?: {}) => void;
  removeFolder: (input: { path: string }, options?: {}) => void;
  attachments: ChatAttachment[];
  /** Uploads via `project.uploadFiles` (when supplied) and stages the results; no-ops (with a rejected promise) when no upload port is wired. */
  addAttachments: (files: File[]) => Promise<void>;
  addAttachment: (attachment: ChatAttachment) => void;
  removeAttachment: (id: string) => void;
  clearAttachments: () => void;
  agent: AgentSelection | undefined;
  setAgent: (next: AgentSelection) => void;
  mention: MentionPopoverState;
  openMention: (query: string) => Promise<void>;
  closeMention: () => void;
  /** Applies a picked mention result to the draft (appends `insertText` or `@label`), then closes the popover. */
  selectMention: (result: MentionResult) => void;
  /** `true` once the draft has content or an attachment — a `<Composer>` gates its send button on this. */
  canSubmit: boolean;
  /** Clears the draft and staged attachments (called after a successful send). */
  reset: () => void;
  /**
   * Writes a draft still waiting out {@link DRAFT_PERSIST_DEBOUNCE_MS} to storage and the host's
   * persistence port now. `<Composer>` calls it on blur. Optional for compatibility with
   * host-created composer controllers.
   */
  flushDraft?: () => void;
}

const EMPTY_MENTION: MentionPopoverState = { open: false, query: '', results: [] };

/**
 * How long typing must pause before the draft reaches `localStorage` and the host's persistence
 * port. Those writes used to run synchronously on every keystroke (owner report 2026-10-08: typing
 * lagged in a long conversation). The in-memory cache tier still updates per keystroke, and every
 * exit path (send, conversation switch, unmount, page hide, blur) writes or discards immediately,
 * so the delay can only cost a draft on a hard crash inside this window.
 */
export const DRAFT_PERSIST_DEBOUNCE_MS = 800;

interface DeferredDraftWrite {
  /** Replaces any pending write with `write`, run once typing pauses. */
  schedule: (write: () => void) => void;
  /** Runs the pending write now, if there is one. */
  flush: () => void;
  /** Drops the pending write without running it. */
  cancel: () => void;
}

/**
 * One pending durable draft write at a time, trailing-edge debounced. Release checks flush and
 * consult the draft owner without adding a browser reload prompt. Flushes on unmount and when
 * the page is hidden (`pagehide`, or `visibilitychange` to hidden — the last event a mobile browser
 * reliably delivers before discarding the tab).
 * @param pageLifecycle The page-exit event sources, captured at mount; `undefined` resolves the
 *   browser's own, `null` subscribes to nothing (unmount still flushes).
 * @complexity Time/space: O(1) per call.
 */
function useDeferredDraftWrite(pageLifecycle: ComposerPageLifecycle | null | undefined, canRelease: () => boolean): DeferredDraftWrite {
  const [lifecycle] = useState(() => (pageLifecycle === undefined ? browserPageLifecycle() : pageLifecycle));
  const pendingRef = useRef<{ timer: ReturnType<typeof setTimeout>; write: () => void } | null>(null);
  const canReleaseRef = useRef(canRelease);
  canReleaseRef.current = canRelease;

  const cancel = useCallback(() => {
    const pending = pendingRef.current;
    if (!pending) return;
    pendingRef.current = null;
    clearTimeout(pending.timer);
  }, []);

  const flush = useCallback(() => {
    const pending = pendingRef.current;
    if (!pending) return;
    pendingRef.current = null;
    clearTimeout(pending.timer);
    pending.write();
  }, []);

  const schedule = useCallback((write: () => void) => {
    if (pendingRef.current) clearTimeout(pendingRef.current.timer);
    const timer = setTimeout(() => {
      pendingRef.current = null;
      write();
    }, DRAFT_PERSIST_DEBOUNCE_MS);
    pendingRef.current = { timer, write };
  }, []);

  useEffect(() => {
    if (lifecycle === null) return flush;
    const { window: page, document: doc } = lifecycle;
    const onVisibilityChange = () => {
      if (doc.visibilityState === 'hidden') flush();
    };
    const onReleaseCheck = (event: Event) => {
      try {
        flush();
        if (!canReleaseRef.current()) event.preventDefault();
      } catch {
        // Host persistence may throw; a release must never discard the only surviving copy.
        event.preventDefault();
      }
    };
    page.addEventListener('pagehide', flush);
    page.addEventListener('jini:release-check', onReleaseCheck);
    doc.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      page.removeEventListener('pagehide', flush);
      page.removeEventListener('jini:release-check', onReleaseCheck);
      doc.removeEventListener('visibilitychange', onVisibilityChange);
      flush();
    };
  }, [flush, lifecycle]);

  return useMemo(() => ({ schedule, flush, cancel }), [schedule, flush, cancel]);
}

function useComposerFolders({ conversationId, openingDraft }: Pick<UseComposerOptions, 'conversationId' | 'openingDraft'>) {
  const [folders, setFolders] = useState(() => openingDraft?.folders ?? readCachedFolders({ conversationId }));
  const remember = useCallback((next: string[]) => {
    if (openingDraft && !conversationId) {
      if (next.length) openingDraft.folders = next;
      else delete openingDraft.folders;
    }
    writeCachedFolders({ conversationId, folders: next });
  }, [conversationId, openingDraft]);
  // Persist inside the state transition with its conversation key: switching cannot write an old
  // render's folders over the newly selected conversation, and a pick survives immediate unmount.
  const addFolders = useCallback(({ folders: picked }: { folders: readonly string[] }, _options = {}) => {
    setFolders(previous => {
      const next = [...new Set([...previous, ...picked])];
      remember(next);
      return next;
    });
  }, [remember]);
  const removeFolder = useCallback(({ path }: { path: string }, _options = {}) => {
    setFolders(previous => {
      const next = previous.filter(folder => folder !== path);
      remember(next);
      return next;
    });
  }, [remember]);
  return { folders, setFolders, addFolders, removeFolder };
}

/** The draft to open with. Only text this composer cached as typed by the person keeps `'composer'`. */
function readInitialDraft({ options }: { options: UseComposerOptions }): { draft: string; origin: ChatMessageOrigin; typed: string } {
  const { conversationId, openingDraft } = options;
  if (openingDraft?.text) return openingDraft.text;
  const stored = options.initialDraft ?? options.persistence?.read() ?? readCachedDraft({ conversationId }) ?? '';
  const recorded = options.initialDraft === undefined && readCachedDraft({ conversationId }) === stored;
  const written = recorded ? readCachedDraftOrigin({ conversationId }) : 'programmatic';
  return { draft: stored, origin: draftOriginAfterWrite({ next: stored, written }), typed: recorded ? readCachedDraftProvenance({ conversationId }) : '' };
}

function useComposerDraftActions({ options, draft: renderedDraft, setDraftState, originRef, typedRef, deferredWrite }: {
  options: UseComposerOptions;
  draft: string;
  setDraftState: Dispatch<SetStateAction<string>>;
  originRef: RefObject<ChatMessageOrigin>;
  typedRef: RefObject<string>;
  deferredWrite: ReturnType<typeof useDeferredDraftWrite>;
}) {
  const { persistence, conversationId, openingDraft } = options;
  const draftBaseline = options.initialDraft ?? '';
  const editedDraft = useRef(false);
  // Also updated on each write, so two writes in one tick still see an emptied composer.
  const latestDraftRef = useRef(renderedDraft);
  latestDraftRef.current = renderedDraft;
  const commitDraft = useCallback(
    (next: string, written: ChatMessageOrigin, typed: string) => {
      const origin = draftOriginAfterWrite({ next, written });
      originRef.current = origin;
      typedRef.current = typed;
      latestDraftRef.current = next;
      setDraftState(next);
      if (openingDraft && !conversationId) rememberOpeningText(openingDraft, { draft: next, origin, typed }, draftBaseline);
      rememberCachedDraft({ conversationId: conversationId, draft: next }, { origin, typed });
      const write = () => {
        persistence?.write(next);
        writeCachedDraft({ conversationId: conversationId, draft: next }, { origin, typed });
      };
      // A cleared draft (send, reset) is written at once and drops any pending write, so a stale
      // timer can never put the sent text back.
      if (next.trim() === '') {
        deferredWrite.cancel();
        write();
        return;
      }
      deferredWrite.schedule(write);
    },
    [persistence, conversationId, deferredWrite, setDraftState, openingDraft, draftBaseline],
  );

  const setRecalledDraft = useCallback((next: string) => {
    latestDraftRef.current = next;
    originRef.current = draftOriginAfterWrite({ next, written: 'programmatic' });
    typedRef.current = '';
    setDraftState(next);
  }, [setDraftState, originRef]);
  const history = useComposerHistory({ setRecalledDraft }, {
    ...(options.historyMessages === undefined ? {} : { messages: options.historyMessages }),
    ...(options.historyScope === undefined ? {} : { scope: options.historyScope }),
    ...(options.historyCap === undefined ? {} : { cap: options.historyCap }),
    ...(options.historyStorage === undefined ? {} : { storage: options.historyStorage }),
    report: options.report,
    ...(conversationId === undefined ? {} : { conversationId }),
  });
  const restoreDraft = useCallback(({ draft, origin, provenance }: { draft: string; origin: ChatMessageOrigin; provenance?: ChatInputProvenance | undefined }) => {
    history.edit({});
    commitDraft(draft, origin, provenance ? restoredDraftProvenance(draft, provenance) : '');
  }, [commitDraft, history.edit]);
  const setDraft = useCallback((next: string, { keepOrigin = false }: { keepOrigin?: boolean } = {}) => {
    // An empty composer has no origin of its own to keep.
    const kept = keepOrigin && latestDraftRef.current !== '';
    const previous = latestDraftRef.current;
    if (!kept) {
      restoreDraft({ draft: next, origin: 'programmatic' });
      return;
    }
    const mark = draftProvenance(previous, typedRef.current).allTextOwn ? '2' : '0';
    const typed = editDraftProvenance({ previous, next, typed: typedRef.current, mark });
    history.edit({});
    commitDraft(next, originRef.current, typed);
  }, [commitDraft, history.edit, restoreDraft, originRef, typedRef]);
  const typeDraft = useCallback((next: string, { source, caret, editStart }: { source?: 'external' | 'dictation'; caret?: number | undefined; editStart?: number | undefined } = {}) => {
    history.edit({});
    editedDraft.current = true;
    const mark = source === 'external' ? '0' : source === 'dictation' ? '2' : '1';
    const typed = editDraftProvenance({ previous: latestDraftRef.current, next, typed: typedRef.current, mark, caret, editStart });
    commitDraft(next, originRef.current, typed);
  }, [commitDraft, history.edit, originRef, typedRef]);
  const readDraftProvenance = useCallback(() => draftProvenance(latestDraftRef.current, typedRef.current), [typedRef]);
  const readDraftOrigin = useCallback(() => originRef.current, [originRef]);
  const markDraftProgrammatic = useCallback(() => { originRef.current = 'programmatic'; typedRef.current = ''; }, [originRef, typedRef]);

  return { history, setDraft, typeDraft, restoreDraft, readDraftProvenance, readDraftOrigin, markDraftProgrammatic, editedDraft };
}

function rememberOpeningText(opening: OpeningComposerDraft, text: NonNullable<OpeningComposerDraft['text']>, baseline: string) {
  if (text.draft === baseline) delete opening.text;
  else opening.text = text;
}

function useAdoptOpeningDraft({ conversationId, openingDraft }: Pick<UseComposerOptions, 'conversationId' | 'openingDraft'>) {
  useEffect(() => {
    if (!conversationId || !openingDraft || openingDraft.boundConversationId !== undefined) return;
    openingDraft.boundConversationId = conversationId;
    // An untouched field belongs to the saved chat. In particular, an empty opening composer
    // must never erase the draft or folders the person left in that chat.
    const text = openingDraft.text;
    if (text) writeCachedDraft({ conversationId, draft: text.draft }, { origin: text.origin, typed: text.typed });
    if (openingDraft.folders) writeCachedFolders({ conversationId, folders: openingDraft.folders });
  }, [conversationId, openingDraft]);
}

function useComposerConversationSwitch({
  conversationId, draft, originRef, typedRef, deferredWrite, setDraftState, setFolders, setAttachments, setMention, editedDraft, keepDraftOnInitialRestore, openingDraft,
}: {
  editedDraft: RefObject<boolean>;
  keepDraftOnInitialRestore: boolean | undefined;
  originRef: RefObject<ChatMessageOrigin>;
  typedRef: RefObject<string>;
  conversationId: UseComposerOptions['conversationId'];
  draft: string;
  openingDraft: OpeningComposerDraft | undefined;
  deferredWrite: ReturnType<typeof useDeferredDraftWrite>;
  setDraftState: Dispatch<SetStateAction<string>>;
  setFolders: Dispatch<SetStateAction<string[]>>;
  setAttachments: Dispatch<SetStateAction<ChatAttachment[]>>;
  setMention: Dispatch<SetStateAction<MentionPopoverState>>;
}): void {
  // Lets the conversation-change effect below read the live draft without taking `draft` as a
  // dependency, which would re-run it on every keystroke.
  const draftRef = useRef(draft);
  draftRef.current = draft;

  // Re-keys the draft (and drops attachments/the mention popover — see this module's doc) when
  // `conversationId` changes WITHOUT a remount — a host that keeps the composer mounted across
  // conversations, unlike a host that remounts `ChatPane` via a conversation-keyed `key` (the
  // `useState` initializer above already handles that case at mount time). Skips the very first
  // render via the ref comparison so it never fights that initializer.
  const previousConversationIdRef = useRef(conversationId);
  useEffect(() => {
    const previousConversationId = previousConversationIdRef.current;
    if (conversationId === previousConversationIdRef.current) return;
    previousConversationIdRef.current = conversationId;
    // The pending write closed over the conversation being left, so this lands under its id.
    deferredWrite.flush();
    const restored = readCachedDraft({ conversationId: conversationId });

    // An id arriving where there was none is NOT a switch between two conversations — it is the one
    // the operator is already looking at finally getting a key (a new chat created server-side
    // mid-compose, or a host that resolves the active id asynchronously after mount). Adopt what
    // they have typed instead of wiping it: writes no-op while the id is absent, so that text
    // exists in this hook's state and nowhere else, and an empty restore must never clobber text
    // the person can currently see. Guarded to `previousConversationId == null` so a real
    // conversation-to-conversation switch still clears, and cannot leak one thread's half-written
    // message into another. Attachments and the mention popover are left alone here for the same
    // reason — nothing was switched away from.
    const opening = previousConversationId == null && conversationId != null;
    const local = preserveOpeningComposer({
      opening, keepDraftOnInitialRestore,
      edited: openingDraft ? openingDraft.text !== undefined : editedDraft.current, restored, draft: draftRef.current,
    });
    setFolders(readCachedFolders({ conversationId }));
    if (local.keepDraft) {
      writeCachedDraft({ conversationId, draft: draftRef.current }, { origin: originRef.current, typed: typedRef.current });
      return;
    }

    originRef.current = restored === null ? 'composer' : readCachedDraftOrigin({ conversationId });
    typedRef.current = readCachedDraftProvenance({ conversationId });
    setDraftState(restored ?? '');
    if (!local.keepAttachments) setAttachments([]);
    setMention(EMPTY_MENTION);
  }, [conversationId, deferredWrite]);

}

function preserveOpeningComposer({ opening, keepDraftOnInitialRestore, edited, restored, draft }: {
  opening: boolean; keepDraftOnInitialRestore: boolean | undefined; edited: boolean; restored: string | null; draft: string;
}) {
  if (!opening) return { keepDraft: false, keepAttachments: false };
  if (keepDraftOnInitialRestore) return { keepDraft: edited, keepAttachments: true };
  const keepDraft = restored === null && draft.trim() !== '';
  return { keepDraft, keepAttachments: keepDraft };
}

function useRestoreComposerAttachments({
  conversationId, setAttachments, validateAttachmentsRef, attachmentsHydratedForRef, openingDraft, hasPendingOpeningUploads,
}: {
  conversationId: UseComposerOptions['conversationId'];
  setAttachments: Dispatch<SetStateAction<ChatAttachment[]>>;
  validateAttachmentsRef: { current: UseComposerOptions['validateAttachments'] };
  attachmentsHydratedForRef: { current: string | null | undefined };
  openingDraft: OpeningComposerDraft | undefined;
  hasPendingOpeningUploads: (() => boolean) | undefined;
}): void {
  // Restores previously staged attachments, but only ones the host confirms still exist. Without a
  // validator this does nothing at all: attachment persistence stays off and only the draft text
  // survives, which is the documented default (see `validateAttachments`).
  useEffect(() => {
    const validate = validateAttachmentsRef.current;
    if (!validate || !conversationId) {
      attachmentsHydratedForRef.current = conversationId;
      return undefined;
    }
    if (retainsOpeningFiles({ conversationId, openingDraft, hasPendingOpeningUploads })) {
      attachmentsHydratedForRef.current = conversationId;
      return undefined;
    }
    const cached = readCachedAttachments({ conversationId: conversationId });
    if (cached === null || cached.length === 0) {
      attachmentsHydratedForRef.current = conversationId;
      return undefined;
    }
    let cancelled = false;
    void (async () => {
      let valid: readonly ChatAttachment[] = [];
      try {
        valid = await validate(cached);
      } catch {
        // A validator that throws tells us nothing about the files, so assume none survived rather
        // than restoring references we cannot vouch for.
        valid = [];
      }
      if (cancelled) return;
      if (valid.length > 0) {
        // Only seeds an untouched composer: anything the operator staged while validation was in
        // flight is theirs and outranks a restore.
        setAttachments((prev) => (prev.length === 0 ? [...valid] : prev));
      } else {
        // Every reference was dead. Purge them so the next load does not pay for this again.
        writeCachedAttachments({ conversationId: conversationId, attachments: [] });
      }
      attachmentsHydratedForRef.current = conversationId;
    })();
    return () => {
      cancelled = true;
    };
  }, [conversationId]);

}

function retainsOpeningFiles({ conversationId, openingDraft, hasPendingOpeningUploads }: {
  conversationId: string; openingDraft: OpeningComposerDraft | undefined;
  hasPendingOpeningUploads: (() => boolean) | undefined;
}): boolean {
  if (openingDraft?.boundConversationId !== conversationId) return false;
  if (!openingDraft.attachments?.length && !hasPendingOpeningUploads?.()) return false;
  if (openingDraft.batchId) writeCachedAttachmentBatchId({ conversationId, batchId: openingDraft.batchId });
  return true;
}

function useRememberOpeningAttachments({ conversationId, openingDraft, attachments }: {
  conversationId: UseComposerOptions['conversationId']; openingDraft: OpeningComposerDraft | undefined; attachments: ChatAttachment[];
}) {
  useEffect(() => {
    if (!openingDraft || conversationId) return;
    if (attachments.length) openingDraft.attachments = attachments;
    else delete openingDraft.attachments;
  }, [conversationId, openingDraft, attachments]);
}

function usePersistComposerAttachments({
  conversationId, attachments, validateAttachmentsRef, attachmentsHydratedForRef,
}: {
  conversationId: UseComposerOptions['conversationId'];
  attachments: ChatAttachment[];
  validateAttachmentsRef: { current: UseComposerOptions['validateAttachments'] };
  attachmentsHydratedForRef: { current: string | null | undefined };
}): void {
  // Persists staged attachments once the restore for THIS conversation has settled. Gated on the
  // settle marker so a mount's initial empty `attachments` cannot delete what is still being
  // restored. An empty list deletes the entry, so a send (which clears attachments) also clears the
  // cached references, matching the draft text's own rule.
  useEffect(() => {
    if (!validateAttachmentsRef.current || !conversationId) return;
    if (attachmentsHydratedForRef.current !== conversationId) return;
    writeCachedAttachments({ conversationId: conversationId, attachments: attachments });
  }, [attachments, conversationId]);

}

function useComposerAttachmentActions({
  project, composerSlots, setAttachments, pendingUploadsRef,
}: {
  project: UseComposerOptions['project'];
  composerSlots: UseComposerOptions['composerSlots'];
  setAttachments: Dispatch<SetStateAction<ChatAttachment[]>>;
  pendingUploadsRef: { current: number };
}) {
  const addAttachment = useCallback((attachment: ChatAttachment) => {
    setAttachments((prev) => [...prev, attachment]);
  }, [setAttachments]);

  const addAttachments = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      if (!project?.uploadFiles) {
        throw new Error('addAttachments requires ProjectContextValue.uploadFiles to be wired by the host');
      }
      pendingUploadsRef.current++;
      let uploaded: ChatAttachment[];
      try { uploaded = await project.uploadFiles(files); }
      finally { pendingUploadsRef.current--; }
      setAttachments((prev) => [...prev, ...uploaded]);
      // `uploadFiles` resolves 1:1 with `files`, in order, on success (see
      // `create-daemon-attachment-uploader.ts`'s "preserved order" doc) - any failure rejects the
      // whole call instead of returning a short array, so this zip never pairs the wrong bytes with
      // the wrong attachment. Caching the original `File` here, at the one moment this hook already
      // holds it, is what lets `AttachmentPreviewModal` show it again later - see
      // `attachment-preview-cache.ts`'s module doc for why the server cannot hand it back.
      uploaded.forEach((a, i) => {
        const file = files[i];
        if (file) cacheAttachmentPreviewSource({ path: a.path, file });
      });
      for (const a of uploaded) composerSlots?.onAttach?.(a);
    },
    [composerSlots, project, pendingUploadsRef, setAttachments],
  );

  const removeAttachment = useCallback((id: string) => {
    setAttachments((prev) => prev.filter((a) => a.path !== id));
  }, [setAttachments]);

  const clearAttachments = useCallback(() => setAttachments([]), [setAttachments]);

  return { addAttachment, addAttachments, removeAttachment, clearAttachments };
}

function useComposerMentionActions({
  composerSlots, draft, setDraft, setMention,
}: {
  composerSlots: UseComposerOptions['composerSlots'];
  draft: string;
  setDraft: (next: string) => void;
  setMention: Dispatch<SetStateAction<MentionPopoverState>>;
}) {
  const openMention = useCallback(
    async (query: string) => {
      setMention({ open: true, query, results: [] });
      const sources = composerSlots?.mentionSources ?? [];
      if (sources.length === 0) return;
      const results = (
        await Promise.all(
          sources.map(async (source) => {
            try {
              return await source.search(query);
            } catch {
              return [];
            }
          }),
        )
      ).flat();
      setMention((prev) => (prev.open && prev.query === query ? { ...prev, results } : prev));
    },
    [composerSlots, setMention],
  );

  const closeMention = useCallback(() => setMention(EMPTY_MENTION), [setMention]);

  const selectMention = useCallback(
    (result: MentionResult) => {
      const insertion = result.insertText ?? `@${result.label} `;
      setDraft(`${draft}${insertion}`);
      setMention(EMPTY_MENTION);
    },
    [draft, setDraft, setMention],
  );

  return { openMention, closeMention, selectMention };
}

export function useComposer(options: UseComposerOptions = {}): UseComposerResult {
  const { composerSlots, conversationId, validateAttachments, openingDraft, hasPendingOpeningUploads } = options;
  const [opening] = useState(() => readInitialDraft({ options }));
  const [draft, setDraftState] = useState<string>(opening.draft);
  const originRef = useRef(opening.origin);
  const typedRef = useRef(opening.typed);
  const { folders, setFolders, addFolders, removeFolder } = useComposerFolders({ conversationId, ...(openingDraft ? { openingDraft } : {}) });
  const [attachments, setAttachments] = useState<ChatAttachment[]>(() => openingDraft?.attachments ?? []);
  const [agent, setAgent] = useState<AgentSelection | undefined>(options.initialAgent);
  const [mention, setMention] = useState<MentionPopoverState>(EMPTY_MENTION);

  const pendingUploadsRef = useRef(0);
  // Held in a ref so an inline arrow from the host does not re-run the restore below on every
  // render. Reassigned each render so a host that swaps implementations still gets the new one.
  const validateAttachmentsRef = useRef(validateAttachments);
  validateAttachmentsRef.current = validateAttachments;

  // Which conversation the attachment restore has already settled for. Compared against the live
  // `conversationId` before any persist, so the switch effect's own `setAttachments([])` can never
  // race ahead and delete the conversation being switched TO. `undefined` means "not settled yet",
  // which is why this is not a boolean.
  const attachmentsHydratedForRef = useRef<string | null | undefined>(undefined);

  const deferredWrite = useDeferredDraftWrite(options.pageLifecycle, () => {
    if (pendingUploadsRef.current > 0) return false;
    // Retry even after the debounce: the cache's memory tier cannot survive guest destruction.
    // Empty values are durable deletions too. A failed remove must not resurrect a cleared draft
    // after this guest is destroyed and storage becomes readable again.
    const textSaved = conversationId ? writeCachedDraft({ conversationId, draft }, { origin: originRef.current, typed: typedRef.current }) : draft.trim() === '';
    const foldersSaved = conversationId ? writeCachedFolders({ conversationId, folders }) : folders.length === 0;
    // Without the host's liveness validator, a remount deliberately does not restore files.
    const filesSaved = canReleaseAttachments({ conversationId, attachments, validateAttachments,
      hydratedFor: attachmentsHydratedForRef.current });
    return textSaved && foldersSaved && filesSaved;
  });
  const { history, setDraft, typeDraft, restoreDraft, readDraftProvenance, readDraftOrigin, markDraftProgrammatic, editedDraft } =
    useComposerDraftActions({ options, draft, setDraftState, originRef, typedRef, deferredWrite });
  useAdoptOpeningDraft({ conversationId, ...(openingDraft ? { openingDraft } : {}) });
  useComposerConversationSwitch({ conversationId, draft, originRef, typedRef, deferredWrite, setDraftState, setFolders, setAttachments, setMention, editedDraft, openingDraft, keepDraftOnInitialRestore: options.keepDraftOnInitialRestore });
  useRememberOpeningAttachments({ conversationId, openingDraft, attachments });
  useRestoreComposerAttachments({ conversationId, setAttachments, validateAttachmentsRef, attachmentsHydratedForRef, openingDraft, hasPendingOpeningUploads });
  usePersistComposerAttachments({ conversationId, attachments, validateAttachmentsRef, attachmentsHydratedForRef });
  const { addAttachment, addAttachments, removeAttachment, clearAttachments } = useComposerAttachmentActions({
    project: options.project, composerSlots, setAttachments, pendingUploadsRef,
  });
  const { openMention, closeMention, selectMention } = useComposerMentionActions({ composerSlots, draft, setDraft, setMention });
  const reset = useCallback(() => {
    setDraft('');
    setFolders([]);
    writeCachedFolders({ conversationId, folders: [] });
    clearAttachments();
    closeMention();
  }, [clearAttachments, closeMention, setDraft, conversationId]);

  const canSubmit = draft.trim().length > 0 || attachments.length > 0 || folders.length > 0;

  return useMemo(
    () => ({ draft, history, setDraft, typeDraft, restoreDraft, readDraftProvenance, readDraftOrigin, markDraftProgrammatic, folders, addFolders, removeFolder, attachments, addAttachments,
      addAttachment, removeAttachment, clearAttachments, agent, setAgent, mention, openMention, closeMention,
      selectMention, canSubmit, reset, flushDraft: deferredWrite.flush }),
    [draft, history, setDraft, typeDraft, restoreDraft, readDraftProvenance, readDraftOrigin, markDraftProgrammatic, folders, addFolders, removeFolder, attachments, addAttachments, addAttachment,
      removeAttachment, clearAttachments, agent, mention, openMention, closeMention, selectMention, canSubmit,
      reset, deferredWrite.flush],
  );
}

/** Never erase a pending restore; once settled, confirm persistence of empty lists as well.
 * Unkeyed empty composers have no stored entry to delete. O(staged files), bounded by the cache.
 */
function canReleaseAttachments({ conversationId, attachments, validateAttachments, hydratedFor }: {
  conversationId: string | null | undefined;
  attachments: readonly ChatAttachment[];
  validateAttachments: UseComposerOptions['validateAttachments'];
  hydratedFor: string | null | undefined;
}, _options = {}): boolean {
  if (!conversationId) return attachments.length === 0;
  if (hydratedFor !== conversationId) return false;
  if (attachments.length > 0 && !validateAttachments) return false;
  return writeCachedAttachments({ conversationId, attachments });
}
