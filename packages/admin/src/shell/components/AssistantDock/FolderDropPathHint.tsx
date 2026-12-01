import type { KitChatTranslator } from "../../../react/kit.js";

import { FolderNoticeFrame } from "./FolderNoticeFrame.js";

/**
 * @file Shown when a folder was dropped on the chat but its OS path could not be read — a plain
 * browser tab never exposes one (only the host's desktop bridge can). The drop itself
 * was swallowed so the folder never uploads; this asks for the path as pasted text instead. Stays
 * until dismissed: the operator needs it while switching to Finder/Explorer to copy the path.
 * When the composer's folder button is showing (`FolderPathButton`), it points there first.
 */
export interface FolderDropPathHintProps {
  readonly onDismiss: () => void;
  /** Whether the composer's folder button is available on this machine. */
  readonly canPickFolder?: boolean;
  /** The host's chat translator hook, injected. */
  readonly useTHook: () => KitChatTranslator;
}

export function FolderDropPathHint({ onDismiss, canPickFolder = false,
  useTHook }: FolderDropPathHintProps) {
  const t = useTHook();
  return (
    <FolderNoticeFrame className="jini-folder-drop-notice--hint" role="status" icon="folder"
      dismiss={{ label: t("Dismiss"), onDismiss }} label={
        canPickFolder
          ? t("Browsers can't share folder paths. Use the folder button, or paste the path (Finder: ⌥⌘C, Explorer: Ctrl+Shift+C).")
          : t("Browsers can't share folder paths. Paste the path instead (Finder: ⌥⌘C, Explorer: Ctrl+Shift+C).")
      } />
  );
}
