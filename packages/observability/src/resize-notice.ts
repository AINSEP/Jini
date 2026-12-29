/** @file The one window `error` event the listeners in this package skip. */

/** The browser's two wordings for "resize observers could not all be told within one frame". It
 * arrives as a window error with no error object, and nothing on the page has failed. */
export const RESIZE_NOTICES: readonly string[] = [
  'ResizeObserver loop completed with undelivered notifications.',
  'ResizeObserver loop limit exceeded',
];

/** A thrown error brings its error object, so one that uses the same words is still reported. */
export function isResizeNotice({ error, message }: { readonly error?: unknown; readonly message?: string | undefined }): boolean {
  return error == null && message !== undefined && RESIZE_NOTICES.includes(message);
}
