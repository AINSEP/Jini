import type { AdminMedia } from "@jini-ai/core/contracts/site/cms-admin-media";
import { agentHandle } from "@jini-ai/core/agent-handles";
import type { MediaProps } from "./Media.js";
import { MediaEditFields } from "./MediaEditFields.js";
import { MediaGenerationFacts } from "./MediaGenerationFacts.js";
// Keep this runtime stylesheet import out of emitted declarations.
import {} from "./media.css";

interface EditMediaPanelProps {
  item: AdminMedia;
  onSaved: () => void;
  onCancel: () => void;
  /**
   * Dependency injection seam for tests — the same convention `Posts.tsx`'s `usePostsHook` uses.
   * Defaulted to the real hook, so production callers pass nothing and behave exactly as before.
   */
  useEditMediaPanelHook: MediaProps["hooks"]["useEditMediaPanelHook"];
  /** Translator closure — see `Media()`'s own `t`. */
  t: (key: string) => string;
  /** Applied to this panel's own `<h2>` so `EditMediaModal`'s wrapping `<dialog>` can point its
   *  `aria-labelledby` at a real heading. Optional so this component still renders a valid (if
   *  unlabeled-by-id) heading if ever mounted standalone, e.g. in a unit test. */
  titleId?: string;
}

/** The metadata edit form for one media item's title/alt/caption/credit (REQ-01) plus the
 *  quick-and-dirty sizing/class/HTML-attributes overrides. Presented inside `EditMediaModal`'s `<dialog>` (owner
 *  ask, 2026-09-07 — see this file's header for why this moved off the grid) rather than rendering
 *  its own card chrome: the dialog itself supplies the surface/border/shadow (`media.css`'s
 *  `.media-edit-dialog`), so this component's own root is a plain content wrapper. */
export function EditMediaPanel(props: EditMediaPanelProps, _optional = {}) {
  const { item, onSaved, onCancel, useEditMediaPanelHook, t, titleId } = props;
  const controller = useEditMediaPanelHook({ item, onSaved, onCancel });
  const { createdByLabel, error } = controller;
  return (
<div
      className="media-edit-modal-body"
      {...agentHandle({ handle: "media-edit-panel" }, {
        role: "region",
        label: "Edit media metadata — title, alt text, caption, credit, size, CSS class and HTML attributes",
      })}
    >
      <div className="editor-header">
        <h2 id={titleId}>
          {t("Editing")} "{item.title}"
        </h2>
        <button type="button" className="jini-btn-ghost media-edit-close" aria-label={t("Close")} onClick={onCancel}
          {...agentHandle({ handle: "media-edit-close" }, { role: "button", label: "Close without saving" })}>
          ×
        </button>
      </div>
      <p className="jini-hint media-edit-created-by">
        <span>{t("Created by")}</span>: <span>{createdByLabel}</span>
      </p>
      <MediaGenerationFacts item={item} t={t} />
      {/* Field layout per the OD reference (od-settings-external-mcp-customform.png): uppercase
          letterspaced label above its control (`.field-label`), short fields pairing into a
          row (`.field-row`) instead of every field stacking full-width regardless of length. */}
      <MediaEditFields item={item} t={t} controller={controller} onCancel={onCancel} />
      {error ? (
        <span className="save-error" role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}
