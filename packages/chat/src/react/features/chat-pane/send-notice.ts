import type { UseChatPaneResult } from './hooks/useChatPane.hooks.js';
import { CATALOG_STALLED_MESSAGE, chatPaneSendBlockerNeedsNotice, describeChatPaneSendBlocker } from './rules.js';

/** A saved model is being sent while the agent's catalog is still pending. */
function sendsDuringPendingCatalog({ pane, apiMode }: { pane: UseChatPaneResult; apiMode: boolean }): boolean {
  return !apiMode && Boolean(pane.selectedAgent?.discoveryPending) && pane.readiness.status === 'ready';
}

/** Whether the composer already covers the catalog, so a raw inventory error must not show beside it. */
export function composerCoversCatalog({ pane, apiMode }: { pane: UseChatPaneResult; apiMode: boolean }): boolean {
  return pane.sendBlocker === 'model-resolving' || sendsDuringPendingCatalog({ pane, apiMode });
}

export interface SendNoticeInput {
  pane: UseChatPaneResult;
  unavailable: boolean;
  /** The model catalog never settled: discovery timed out or the latest catalog read failed. */
  catalogStalled: boolean;
  /** BYOK mode: the selected CLI's catalog does not concern the send. */
  apiMode?: boolean | undefined;
  t: (key: string) => string;
}

export interface SendNotice {
  readonly sendDisabledReason: string | undefined;
  /** Shown above the composer. */
  readonly notice: string | undefined;
  /** The notice is the reason Send is blocked, so Send is described by it. */
  readonly describesSend: boolean;
  readonly showsRetry: boolean;
}

/** The message for why Send is blocked; streaming is not a block. */
function sendBlockerMessage({ blocker, catalogStalled }: { blocker: UseChatPaneResult['sendBlocker']; catalogStalled: boolean }): string | undefined {
  if (blocker === null || blocker === 'streaming') return undefined;
  // Waiting is only honest while a retry is coming: once the window ends, say it didn't load.
  return blocker === 'model-resolving' && catalogStalled ? CATALOG_STALLED_MESSAGE : describeChatPaneSendBlocker(blocker);
}

/** Why Send is blocked (streaming is not a block), and whether that reason also shows as a notice.
 * The notice can also be there with Send working: a stalled list behind a saved model. */
export function resolveSendBlockerNotice(input: SendNoticeInput, _optional = {}): SendNotice {
  const { pane, unavailable, catalogStalled, t } = input;
  const message = sendBlockerMessage({ blocker: pane.sendBlocker, catalogStalled });
  const sendDisabledReason = message === undefined ? undefined : t(message);
  const none: SendNotice = { sendDisabledReason, notice: undefined, describesSend: false, showsRetry: false };
  // While the pane is unavailable its own banner (loading, no usable CLI) already says it.
  if (unavailable) return none;
  // MOVE: the reason used to sit in the composer's footer row beside the folder and model buttons.
  // It is now a notice above the composer, with the other pane notices; Send's tooltip keeps it.
  if (chatPaneSendBlockerNeedsNotice({ blocker: pane.sendBlocker })) {
    // Root: tying Retry to exhaustion left a blocked composer without an action for up to 15 minutes.
    // Retry is offered for the whole catalog wait while Send is blocked, but the copy stays honest:
    // "waiting" while the automatic retry budget is still running, "didn't load" only once it is
    // spent or a read failed.
    return { sendDisabledReason, notice: sendDisabledReason, describesSend: true, showsRetry: pane.sendBlocker === 'model-resolving' };
  }
  // With a saved model Send works, so nothing is waiting: only a list that did not load is worth
  // saying, with a way to try again.
  if (catalogStalled && sendsDuringPendingCatalog({ pane, apiMode: input.apiMode === true })) {
    return { ...none, notice: t(CATALOG_STALLED_MESSAGE), showsRetry: true };
  }
  return none;
}
