import { agentHandle } from "@jini-ai/core/agent-handles";
import { type Translate } from "@jini-ai/core/text";
import type { AdminKitValues, StandingDraftAutosaveSnapshot } from "../../../react/kit.js";

export const POST_DRAFT_RESTORE_HANDLE = "post-autosave-restore";

/** The banner action's arguments, with an opaque revision issued by the bound editor session. */
export function serializePostDraftRestore(
  { id, draftRevision }: { id: string; draftRevision: string },
): { id: string; expectedDraftRevision: string; action: "restore" } {
  return { id, expectedDraftRevision: draftRevision, action: "restore" };
}
/**
 * The package owns the captured-versus-server timestamp comparison; the host supplies translated copy.
 * The former feature-local stale predicate compared the draft's base version against the current
 * version (see `PostRepoPort.writeAutosave`), and its separate banner used a caller-supplied clock.
 * That old interpolated banner was untranslated because the static dictionary lacked interpolation;
 * the shared recovery message instead receives the host translator and saved timestamps.
 *
 * Admin imports no UI package, so the host injects that shared `standingDraftRecoveryMessage` as a
 * required prop (same function its kit exposes as `AdminKitValues["standingDraftRecoveryMessage"]`).
 */

/**
 * Standing-draft autosave (2026-09-06) — the "restore or discard" recovery banner. Never rendered
 * unless `usePostEditor` found a parked draft on mount (`recoverableDraft`); never applies it on its
 * own — both buttons require an explicit click, per the owner's own worry about silently clobbering
 * a different tab/operator's work. `standingDraftRecoveryMessage` (injected by the host)
 * owns the actual wording decision so this component stays markup only. Mirrors
 * `features/pages/PageEditor.tsx`'s identical `PageAutosaveRecoveryBanner`, `agentHandle`-tagged
 * and copy-through-`t` because this screen already uses both throughout, unlike Pages'.
 */
export function PostAutosaveRecoveryBanner({
  recoverableDraft,
  serverUpdatedAt,
  onRestore,
  onDiscard,
  t,
  standingDraftRecoveryMessage,
}: {
  recoverableDraft: StandingDraftAutosaveSnapshot;
  serverUpdatedAt: string;
  onRestore: () => void;
  onDiscard: () => void;
  t: Translate;
  standingDraftRecoveryMessage: AdminKitValues["standingDraftRecoveryMessage"];
}) {
  return (
    <div
      className="jini-post-notice jini-post-notice--warning"
      {...agentHandle({ handle: "post-autosave-recovery" }, {
        role: "region",
        label: "An unsaved draft from a previous session was found — restore it or discard it",
      })}
    >
      <p>{standingDraftRecoveryMessage({ draft: recoverableDraft, t, serverUpdatedAt })}</p>
      <button
        type="button"
        className="jini-post-notice__btn"
        onClick={onRestore}
        {...agentHandle({ handle: POST_DRAFT_RESTORE_HANDLE }, { role: "button", label: "Apply the recovered draft into the editor" })}
      >
        {t("Restore")}
      </button>
      <button
        type="button"
        className="jini-post-notice__btn"
        onClick={onDiscard}
        {...agentHandle({ handle: "post-autosave-discard" }, { role: "button", label: "Discard the recovered draft without applying it" })}
      >
        {t("Discard")}
      </button>
    </div>
  );
}
