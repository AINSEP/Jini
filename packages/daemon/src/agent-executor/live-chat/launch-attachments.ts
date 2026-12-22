/** How a launch uses the live chats' attachment folders: hand-over per message, sweep at start, removal at shutdown. */
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import type { AgentExecutor } from '../contracts.js';
import type { ExecutorScope, MutableRunInput } from '../launch.js';
import { sweepChatAttachments } from './chat-attachments.js';

/** Folder-limited runs are left alone: their grants must stay inside the filesystem root. */
export async function useChatAttachmentFolder({ scope, input, def }: { scope: ExecutorScope; input: MutableRunInput; def: RuntimeAgentDef }, _options = {}) {
  if (def.imageDelivery !== 'prompt-path' || input.filesystemRoot !== undefined) return;
  const key = scope.warm?.attachmentsKey({ input, def });
  if (!key) return;
  try {
    const staged = await scope.chatAttachments({ key, prompt: input.prompt,
      imagePaths: input.imagePaths, extraAllowedDirs: input.extraAllowedDirs });
    if (input.imagePaths) input.imagePaths = staged.imagePaths;
    input.extraAllowedDirs = staged.extraAllowedDirs;
    scope.filesystemTemps.set(input.runId, [...(scope.filesystemTemps.get(input.runId) ?? []), ...staged.copies]);
  } catch (error) {
    scope.logger.warn({ message: 'LIVE_CHAT_ATTACHMENT_FOLDER_FAILED: This message keeps its own upload folder.' }, { error });
  }
}

/** Runs in the background at start, so folders left by a crashed process do not pile up. */
export function sweepEndedAttachmentFolders({ enabled, logger }: { enabled: boolean; logger: ExecutorScope['logger'] }, _optional = {}) {
  if (!enabled) return;
  void sweepChatAttachments().catch(error => {
    logger.warn({ message: 'LIVE_CHAT_ATTACHMENT_SWEEP_FAILED: Folders left by ended processes stay in the temporary directory.' }, { error });
  });
}

/** A full shutdown also removes the attachment folders, after the processes that read them have stopped. */
export function liveChatControls({ scope }: { scope: ExecutorScope }, _optional = {}): Pick<AgentExecutor, 'closeLiveChats' | 'closeWarmSessions'> {
  const { warm } = scope;
  if (!warm) return {};
  const close: NonNullable<AgentExecutor['closeLiveChats']> = async input => {
    await warm.close(input);
    if (input.shutdown && !input.idleOnly && !input.afterTurn) await scope.chatAttachments.close();
  };
  return { closeLiveChats: close, closeWarmSessions: close };
}
