import { ChatCleanupDialog } from "../components/ChatCleanupDialog.js";
import { Icon } from "../components/Icon.js";

import type { ChatCleanupConfirm, WiredChatCleanup } from "./chat-cleanup.hooks.js";

/**
 * The chat cleanup's home in the chat settings dialog (its `displayExtra` slot): a broom toggle with
 * its label, which turns on row ticking in the chat list, and the 1–365 day chooser in front of
 * `ChatCleanupDialog` (which shows the server's count, bytes and kept reasons before anything is
 * deleted). Holds no state of its own; everything comes from the injected {@link WiredChatCleanup}.
 *
 * Why the toggle is a plain icon button and not `cleanup.kit.Button`: the kit button is the host's
 * filled action button, and as the dock header's "Clean up chats" it rendered as a large accent text
 * button among the header's small icons (owner, 2026-11-29). The kit button stays for the actions.
 *
 * @param props.confirm - Unused here (delete-selected lives in {@link ChatCleanupSelectionActions});
 *   kept so both halves take the same props from the host.
 * @complexity O(k) in the number of kept chats the preview names.
 */
export function ChatCleanupPanel({ cleanup }: { cleanup: WiredChatCleanup; confirm: ChatCleanupConfirm }, _optional = {}) {
  return (
    <div className="jini-chat-cleanup">
      <button type="button" className="jini-chat-cleanup-toggle" aria-expanded={cleanup.open} title={cleanup.copy.open}
        onClick={() => cleanup.setOpen(!cleanup.open)}>
        <Icon name="broom" size={16} />
        <span>{cleanup.copy.open}</span>
      </button>
      {cleanup.open ? <div className="jini-chat-cleanup-panel">
        <label className="jini-chat-cleanup-age">
          {cleanup.copy.olderThan}
          <input type="number" min={1} max={365} step={1} value={Number.isNaN(cleanup.olderThanDays) ? "" : cleanup.olderThanDays}
            onChange={(event) => cleanup.setOlderThanDays(event.currentTarget.valueAsNumber)} />
        </label>
        <ChatCleanupDialog useChatCleanup={cleanup.useDialog} kit={cleanup.kit} copy={cleanup.copy.dialog} onDone={() => cleanup.setOpen(false)} />
        {cleanup.error ? <p role="alert" className="jini-chat-cleanup-error">{cleanup.error}</p> : null}
      </div> : null}
    </div>
  );
}

/**
 * The chat list's foot while rows are ticked (`ConversationList`'s `selectionActions`): "Delete
 * selected", which asks `confirm` first, and "Done", which leaves ticking mode. They sit under the
 * ticks they act on; a header button for them read as unrelated chrome.
 *
 * @param props.confirm - The admin confirm dialog; delete-selected waits for its visible answer.
 * @complexity O(1).
 */
export function ChatCleanupSelectionActions({ cleanup, confirm }: { cleanup: WiredChatCleanup; confirm: ChatCleanupConfirm }, _optional = {}) {
  const { Button } = cleanup.kit;
  const count = cleanup.selectedIds.length;
  return <>
    <Button type="button" data-variant="danger" disabled={count === 0} onClick={() => { void cleanup.deleteSelected({ confirm }); }}>
      {cleanup.copy.deleteSelected({ count })}
    </Button>
    <Button type="button" data-variant="ghost" onClick={() => cleanup.setOpen(false)}>{cleanup.copy.done}</Button>
    {cleanup.error ? <p role="alert" className="jini-chat-cleanup-error">{cleanup.error}</p> : null}
  </>;
}
