import type { ReactElement } from "react";
import type { KitChatTranslator } from "../../../react/kit.js";
import type { FolderDropMode } from "../../../screens/fs-files/folder-drop-port.js";

import { FolderNoticeFrame } from "./FolderNoticeFrame.js";

/**
 * @file `ui.spec.md` §1: brief, dismissible confirmation that a dropped folder is now the
 * workspace's readable `custom` fs-files root (SPEC-053, REQ-02). Renders only after the
 * `custom`-root call actually succeeds — never optimistically — per `ui.spec.md` §4; the caller
 * (the host's folder-drop hook, `useFolderDrop`) owns that timing, this component only renders what it is told.
 * In reference-only mode it instead confirms that the folder was staged, without a root write.
 *
 * `autoDismissMs` (`ui.spec.md` §2.1) is intentionally NOT a prop here: `useFolderDrop` already owns
 * a single dismiss timer (`scheduleAutoDismiss`) as the one source of truth for when this notice
 * disappears. A second, component-local timer would risk two independent clocks disagreeing about
 * when to call `onDismiss` — a correctness footgun for a purely cosmetic feature, not a behavior a
 * duplicate timer buys back. The parent stops rendering this component (or unmounts) once its own
 * timer fires; there is nothing left for this component to time itself.
 */
export interface FolderDropConfirmationProps {
  /** The absolute path just set as the `custom` root, or the staged reference in reference-only mode. */
  readonly path: string;
  /** All folders staged by this drop; the custom file root still names only `path`. */
  readonly paths?: readonly string[] | undefined;
  /** Set when this drop replaced an already-active `custom` root — wording differs accordingly. */
  readonly replacedPreviousPath?: string | null;
  /** Defaults to confirming a successful custom-root write. */
  readonly mode?: FolderDropMode | undefined;
  /** Auto-timeout or explicit dismiss — no state change beyond removing this notice from view. */
  readonly onDismiss: () => void;
  /** The host's chat translator hook, injected. */
  readonly useTHook: () => KitChatTranslator;
}

function confirmationLabel({ path, paths, replacedPreviousPath, mode, t }: Pick<FolderDropConfirmationProps,
  "path" | "paths" | "mode"> & { replacedPreviousPath: string | null | undefined; t: KitChatTranslator }): string {
  if (paths && paths.length > 1) {
    // One sentence key, not two fragments: locales order the folder list and the root differently.
    const list = paths.join(", ");
    return mode === "reference-only"
      ? t("Folders referenced for the assistant: {paths}. No filesystem access was granted.", { paths: list })
      : t("Folders added to the message: {paths}. Active file root: {path}.", { paths: list, path });
  }
  if (mode === "reference-only") return t("Folder referenced for the assistant: {path}. No filesystem access was granted.", { path });
  return replacedPreviousPath
    ? t("The assistant can now read {path}, replacing the previous folder.", { path })
    : t("The assistant can now read {path}.", { path });
}

export function FolderDropConfirmation({ path, paths, replacedPreviousPath, mode, onDismiss,
  useTHook }: FolderDropConfirmationProps): ReactElement {
  const t = useTHook();
  return (
    <FolderNoticeFrame className="jini-folder-drop-notice--confirmation" role="status" icon="folder"
      dismiss={{ label: t("Dismiss"), onDismiss }} label={confirmationLabel({ path, paths, replacedPreviousPath, mode, t })} />
  );
}
