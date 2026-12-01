import { useAdminKitValues } from "../../../react/kit.js";
import { useEditMediaModal as useAdminDialog, type EditMediaModalController } from "../../../screens/media/hooks/use-edit-media-modal.hooks.js";

export type MessageOverflowModalController = EditMediaModalController;

/** Bind the host's kit helpers to the shared native-dialog lifecycle. The existing exported
 * hook signature stays stable for host composition and injected component fakes. */
export function useMessageOverflowModal({ open, onClose, useDialogHook = useAdminDialog }: { open: boolean; onClose: () => void; useDialogHook?: typeof useAdminDialog }, _options: Record<string, never> = {}): MessageOverflowModalController {
  const { openLightboxDialog, closeLightboxDialog } = useAdminKitValues();
  return useDialogHook({ open, onClose, openLightboxDialog, closeLightboxDialog });
}
