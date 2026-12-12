/**
 * @file Page limits shared by the member client and every store adapter.
 *
 * The client parses caller input; the store clamps again so a direct adapter call cannot return
 * an unbounded page.
 */

/** Default inbox page size when the caller names none. */
export const INBOX_DEFAULT_PAGE_SIZE = 20;

/** Hard inbox page ceiling; a larger request is clamped, never refused. */
export const INBOX_MAX_PAGE_SIZE = 100;
