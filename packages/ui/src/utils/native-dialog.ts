/** Idempotent native open. `showModal()` throws on an already-open dialog in real browsers; the
 *  attribute fallback covers DOM environments without it (jsdom). */
export function openNativeDialog(dialog: HTMLDialogElement): void {
  if (typeof dialog.showModal === "function") {
    if (!dialog.open) dialog.showModal();
    return;
  }
  dialog.setAttribute("open", "");
}

/** The close-side mirror of {@link openNativeDialog} — same fallback and already-closed guard. */
export function closeNativeDialog(dialog: HTMLDialogElement): void {
  if (typeof dialog.close === "function") {
    if (dialog.open) dialog.close();
    return;
  }
  dialog.removeAttribute("open");
}
