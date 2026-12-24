import { useId, type ReactNode } from 'react';
import { WorkingDirPicker } from '@jini-ai/ui';
import { Composer, type ComposerProps } from '../../../components/Composer.js';
import { Icon } from '../../../components/Icon.js';
import type { ComposerSlots } from '../../../slots.js';
import { definedProps } from '../../../util/defined-props.js';
import type { ChatPaneProps, ChatPaneWorkingDirectoryAccess } from '../types.js';
import type { UseChatPaneResult } from '../hooks/useChatPane.hooks.js';
import type { UseChatPaneFileDropResult } from '../hooks/useChatPaneFileDrop.hooks.js';
import { resolveSendBlockerNotice } from '../send-notice.js';
type WorkingDirectoryControlPlacement = 'below' | 'composer' | 'none';

interface WorkingDirectoryControlsInput {
  workingDirectoryAccess: ChatPaneWorkingDirectoryAccess | undefined;
  workingDirectoryControlPlacement: WorkingDirectoryControlPlacement;
  pane: UseChatPaneResult;
  t: (key: string) => string;
}

/** Choose one control owner; the below picker retains its validation, polling and clear handlers. */
function resolveWorkingDirectoryControls({ workingDirectoryAccess, workingDirectoryControlPlacement, pane, t }: WorkingDirectoryControlsInput, _optional = {}): {
  composer?: Pick<ComposerProps, 'workingDirectory' | 'onChangeWorkingDirectory' | 'onPickWorkingDirectory'>;
  below?: ReactNode;
} {
  if (workingDirectoryControlPlacement === 'none') return {};
  if (!workingDirectoryAccess) return { composer: {
    workingDirectory: pane.workingDirectory,
    onChangeWorkingDirectory: (directory) => void pane.selectRecentDirectory(directory),
  } };
  if (workingDirectoryControlPlacement === 'composer') return { composer: {
    workingDirectory: pane.workingDirectory,
    onPickWorkingDirectory: () => void pane.pickWorkingDirectory(),
  } };
  // The remaining placement is 'below'; no second renderer needs to repeat this decision.
  return { below: (
    <div className="jini-chat-pane__workdir">
      <WorkingDirPicker
        workingDir={pane.workingDirectory}
        recentDirs={[...pane.recentDirectories]}
        onPickDirectory={() => void pane.pickWorkingDirectory()}
        onSelectRecent={(directory) => void pane.selectRecentDirectory(directory)}
        onClear={pane.clearWorkingDirectory}
        invalid={pane.workingDirectoryInvalid}
        onOpen={() => void pane.openWorkingDirectoryPicker()}
        labels={{ trigger: t('Select working directory') }}
      />
    </div>
  ) };
}

interface ChatPaneComposerAreaProps {
  report?: ChatPaneProps['report'];
  agentHandle: string | false;
  fileDrop: UseChatPaneFileDropResult;
  uploadAttachments: ChatPaneProps['uploadAttachments'];
  pane: UseChatPaneResult;
  disabled: boolean;
  unavailable: boolean;
  placeholder: string | undefined;
  slots: ComposerSlots;
  attachmentAccept: ChatPaneProps['attachmentAccept'];
  attachmentDescription: ChatPaneProps['attachmentDescription'];
  workingDirectoryIcon: ChatPaneProps['workingDirectoryIcon'];
  workingDirectoryAccess: ChatPaneWorkingDirectoryAccess | undefined;
  workingDirectoryControlPlacement: WorkingDirectoryControlPlacement;
  /** The model catalog never settled; the `model-resolving` notice then offers retry.
   *  Discovery timed out or the latest catalog read failed. */
  catalogStalled: boolean;
  /** BYOK mode: the selected CLI's catalog does not concern the send. */
  apiMode?: boolean | undefined;
  onRetryCatalog?: (() => void) | undefined;
  t: (key: string) => string;
}

/** The drop target, composer, and working-directory block — everything below the status banners
 * that reads/writes the live pane. Cancelling an in-flight run is not a separate control here: it
 * lives in the composer's own trailing button, which swaps from send to stop while streaming (see
 * `Composer`'s `running`/`onCancel` props) — the same control an operator's attention is already
 * on, rather than a second affordance elsewhere in the pane they'd have to go find.
 *
 * The pending-turn strip previously lived here (a banner bolted above the composer). It now
 * renders inside `<MessageList>` itself, as the newest transcript entry — see that component's
 * `pendingPrompts` prop and this component's own call site below. */
export function ChatPaneComposerArea({
  agentHandle, fileDrop, uploadAttachments, pane, disabled, unavailable, placeholder, slots,
  attachmentAccept, attachmentDescription, workingDirectoryAccess, workingDirectoryControlPlacement, workingDirectoryIcon,
  catalogStalled, apiMode, onRetryCatalog, t, report,
}: ChatPaneComposerAreaProps): ReactNode {
  const sendDisabledReasonId = useId();
  const { sendDisabledReason, notice, describesSend, showsRetry } = resolveSendBlockerNotice({ pane, unavailable, catalogStalled, apiMode, t });
  const directory = resolveWorkingDirectoryControls({ workingDirectoryAccess, workingDirectoryControlPlacement, pane, t });
  return (
    <div
      className={`jini-chat-pane__drop-target${fileDrop.draggingFiles ? ' is-dragging-files' : ''}`}
      data-testid="chat-pane-file-drop-target"
      data-dragging-files={fileDrop.draggingFiles ? 'true' : 'false'}
      // A disabled composer still consumes drops to prevent browser navigation to a file.
      {...(uploadAttachments === undefined ? {} : fileDrop.targetProps)}
    >
      {fileDrop.draggingFiles ? (
        <span className="jini-chat-pane__drop-announcement" role="status">
          {t('Drop files to attach')}
        </span>
      ) : null}
      <ChatPaneComposerBlocker uploadsPending={pane.sendBlocker === 'uploads-pending'} sendDisabledReasonId={sendDisabledReasonId}
        notice={notice}
        showsRetry={showsRetry} onRetry={onRetryCatalog} retryLabel={t('Retry')} />
      <Composer
        report={report}
        agentHandle={agentHandle}
        composer={pane.composer}
        onSend={() => void pane.send()}
        // Streaming no longer locks the textarea: `pane.send()` queues a turn typed during a run
        // rather than refusing it, so the operator can keep writing while the agent thinks.
        disabled={disabled || unavailable}
        // The one blocker `send()` handles itself. Every other refusal still greys out the button.
        sendDisabled={!pane.canSend && (pane.sendBlocker !== 'streaming' || !pane.composer.draft.trim())}
        {...definedProps({ source: { sendDisabledReason, sendDisabledReasonId: describesSend ? sendDisabledReasonId : undefined } })}
        running={pane.conversation.isStreaming}
        onCancel={pane.conversation.cancel}
        {...definedProps({ source: { placeholder } })}
        slots={slots}
        {...(uploadAttachments === undefined ? {} : { attachmentPicker: {
          onFiles: pane.addAttachments, uploading: pane.isUploadingAttachments,
          ...definedProps({ source: { accept: attachmentAccept, description: attachmentDescription } }),
        } })}
        {...directory.composer}
        {...definedProps({ source: { workingDirectoryIcon } })}
      />
      {directory.below}
    </div>
  );
}

function ChatPaneComposerBlocker({ uploadsPending, sendDisabledReasonId, notice, showsRetry, onRetry, retryLabel }: {
  uploadsPending: boolean; sendDisabledReasonId: string;
  notice: string | undefined;
  /** The retry button renders only when the stalled-catalog notice is showing and the host wired a retry.
   *  Only a host with a rescan action can offer Retry. */
  showsRetry: boolean; onRetry: (() => void) | undefined; retryLabel: string;
}): ReactNode {
  return notice !== undefined ? (
        <div id={sendDisabledReasonId} className="jini-chat-pane__status jini-chat-pane__blocker" role="status">
          {uploadsPending ? <Icon name="spinner" size={13} /> : null}
          <span>{notice}</span>
          {showsRetry && onRetry ? <button type="button" className="jini-chat-pane__error-action" onClick={onRetry}>{retryLabel}</button> : null}
        </div>
  ) : null;
}
