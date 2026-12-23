import type { StandingDraftAutosaveSnapshot, StandingDraftStaleBasis } from "@jini-ai/core/contracts/standing-draft";
import { useRef, useState, type ComponentProps, type ReactNode } from "react";
import type { PageExternalChangeBanner as PageExternalChangeBannerType } from "../../../pages/PageExternalChangeBanner.js";
import { type PostSaveConflict, postAutosaveStaleBasisMessage, postVersionConflictMessage } from "../../post-editor-rules.js";
import { type Translate } from "@jini-ai/core/text";

/** The host's injected notice components, typed by the props this composer passes them. */
type PostAutosaveRecoveryBannerComponent = (props: {
  recoverableDraft: StandingDraftAutosaveSnapshot; serverUpdatedAt: string; onRestore: () => void; onDiscard: () => void;
  t: Translate; standingDraftRecoveryMessage: (required: { draft: StandingDraftAutosaveSnapshot; t: Translate; serverUpdatedAt?: string }, optional?: { formatSavedAt?: (iso: string) => string }) => string;
}) => ReactNode;
type PostAutosaveStaleBannerComponent = (props: { staleBasis: StandingDraftStaleBasis; staleBasisMessage: (staleBasis: StandingDraftStaleBasis) => string }) => ReactNode;
type PostVersionConflictBannerComponent = (props: {
  saveConflict: PostSaveConflict; versionConflictMessage: (conflict: PostSaveConflict) => string;
  saving?: boolean; onSaveAnyway: () => void; onLoadLatest: () => void; onDismiss: () => void; t: Translate;
}) => ReactNode;

/**
 * The four "something happened to your work" notices, grouped into one component so their four
 * independent render decisions are scored in this scope instead of accumulating onto `PostEditor`'s
 * — the same extraction `PostEditorHeader`/`PostEditorActions` above already document, and the
 * reason this exists at all: adding the stale-basis notice put `PostEditor` at a complexity of 10
 * against this repo's ceiling of 9.
 *
 * Deliberately NOT merged into a single "pick the most important one" banner. All four can be true
 * at once and each reports a different fact with a different remedy — see `PostAutosaveStaleBanner`'s
 * own doc for the distinction. Suppressing one because another is showing would put the operator
 * back to guessing which of their edits actually survived.
 *
 * One exception (UI check 2026-10-31): the stale-basis notice waits while the outside-change notice
 * is up. Both report the same event — the stored version moved past this editor's basis — and two
 * stacked banners for one assistant save read as two problems. The outside-change notice carries
 * the choices; if the operator keeps their edits it goes, and the stale-basis notice (still true:
 * autosaving is paused) comes back.
 *
 * Order is deliberate: recovery (work from a previous session, an explicit choice to make) first,
 * then the stale-basis notice (a condition still true right now), then the rejected save (the most
 * recent thing the operator personally did), then the outside change awaiting a choice.
 */
function usePostNoticeActions({ recoverableDraft, discardRecoveredDraft, saveOverwritingConflict, saving }: {
  recoverableDraft: StandingDraftAutosaveSnapshot | null;
  discardRecoveredDraft: () => Promise<void>;
  saveOverwritingConflict: () => Promise<void>;
  saving: boolean | undefined;
}) {
  const [discardFailure, setDiscardFailure] = useState<StandingDraftAutosaveSnapshot | null>(null);
  const [overwriting, setOverwriting] = useState(false);
  const pending = useRef(false);

  async function discard() {
    setDiscardFailure(null);
    try {
      await discardRecoveredDraft();
    } catch {
      setDiscardFailure(recoverableDraft);
    }
  }
  async function overwrite() {
    if (saving || pending.current) return;
    pending.current = true;
    setOverwriting(true);
    try {
      await saveOverwritingConflict();
    } finally {
      pending.current = false;
      setOverwriting(false);
    }
  }
  return { discard, overwrite, saving: Boolean(saving) || overwriting, discardFailed: discardFailure !== null && discardFailure === recoverableDraft };
}

export function PostEditorNotices({
  recoverableDraft,
  serverUpdatedAt,
  restoreRecoveredDraft,
  discardRecoveredDraft,
  autosaveStaleBasis,
  saveConflict,
  saveOverwritingConflict,
  saving,
  dismissSaveConflict,
  pendingExternalVersion,
  loadExternalChange,
  dismissExternalChange,
  t, PostAutosaveRecoveryBanner, PostAutosaveStaleBanner, PostVersionConflictBanner, PageExternalChangeBanner, standingDraftRecoveryMessage, pageExternalChangeBindings,
}: {
  PostAutosaveRecoveryBanner: PostAutosaveRecoveryBannerComponent;
  PostAutosaveStaleBanner: PostAutosaveStaleBannerComponent;
  PostVersionConflictBanner: PostVersionConflictBannerComponent;
  PageExternalChangeBanner: typeof PageExternalChangeBannerType;
  standingDraftRecoveryMessage: (required: { draft: StandingDraftAutosaveSnapshot; t: Translate; serverUpdatedAt?: string }, optional?: { formatSavedAt?: (iso: string) => string }) => string;
  pageExternalChangeBindings: Pick<ComponentProps<typeof PageExternalChangeBannerType>, "agentHandle" | "copy">;
  recoverableDraft: StandingDraftAutosaveSnapshot | null;
  serverUpdatedAt: string;
  restoreRecoveredDraft: () => void;
  discardRecoveredDraft: () => Promise<void>;
  autosaveStaleBasis: StandingDraftStaleBasis | null;
  saveConflict: PostSaveConflict | null;
  saveOverwritingConflict: () => Promise<void>;
  saving?: boolean;
  dismissSaveConflict: () => void;
  pendingExternalVersion: number | null;
  loadExternalChange: () => Promise<void>;
  dismissExternalChange: () => void;
  t: Translate;
}, _optional = {}) {
  const actions = usePostNoticeActions({ recoverableDraft, discardRecoveredDraft, saveOverwritingConflict, saving });
  return (
    <>
      {recoverableDraft ? (
        <PostAutosaveRecoveryBanner
          recoverableDraft={recoverableDraft}
          serverUpdatedAt={serverUpdatedAt}
          onRestore={restoreRecoveredDraft}
          onDiscard={() => void actions.discard()}
          t={t}
          standingDraftRecoveryMessage={standingDraftRecoveryMessage}
        />
      ) : null}
      {actions.discardFailed && <p role="alert" className="notice error">{t("Could not discard the recovered draft. Try again.")}</p>}
      {autosaveStaleBasis && pendingExternalVersion == null && !saveConflict ? <PostAutosaveStaleBanner staleBasis={autosaveStaleBasis} staleBasisMessage={postAutosaveStaleBasisMessage} /> : null}
      {saveConflict ? (
        <PostVersionConflictBanner
          saveConflict={saveConflict}
          versionConflictMessage={conflict => postVersionConflictMessage(conflict, { t })}
          saving={actions.saving}
          onSaveAnyway={() => void actions.overwrite()}
          onLoadLatest={() => void loadExternalChange()}
          onDismiss={() => { dismissSaveConflict(); dismissExternalChange(); }}
          t={t}
        />
      ) : null}
      {pendingExternalVersion != null && !saveConflict ? (
        <PageExternalChangeBanner onLoadLatest={() => void loadExternalChange()} onKeepEdits={dismissExternalChange} t={t} {...pageExternalChangeBindings}
          copy={{ ...pageExternalChangeBindings.copy, messageKey: "This post changed outside the editor. Loading the latest version discards your unsaved edits." }} />
      ) : null}
    </>
  );
}
