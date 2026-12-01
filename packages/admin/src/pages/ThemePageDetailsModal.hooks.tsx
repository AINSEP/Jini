import { useAdminKitValues } from "../react/kit.js";
import { useEditMediaModal as useAdminDialog } from "../screens/media/hooks/use-edit-media-modal.hooks.js";

export type ThemePageDetailsModalController = ReturnType<typeof useAdminDialog>;

/** Bind the host's kit helpers to the shared native-dialog lifecycle. The existing exported
 * hook signature stays stable for host composition and injected component fakes. */
export function useThemePageDetailsModal({ open, onClose, useDialogHook = useAdminDialog }: { open: boolean; onClose: () => void; useDialogHook?: typeof useAdminDialog }, _options = {}): ThemePageDetailsModalController {
  const { openLightboxDialog, closeLightboxDialog } = useAdminKitValues();
  return useDialogHook({ open, onClose, openLightboxDialog, closeLightboxDialog });
}
