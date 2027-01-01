import { fetchWithTimeout } from '@jini-ai/platform/fetch-with-timeout';
import { FETCH_TIMEOUT_MS } from '@jini-ai/core/net';
import type { ChatAttachment } from '@jini-ai/chat/core';
import { z } from 'zod';
import { createDaemonChatPaneProps, type ChatPaneAgentSelection } from '@jini-ai/chat/react';

/**
 * Reference-host HTTP effects consumed by the package-owned runtime hook.
 *
 * Composer drag-and-drop and file-picker uploads for every pane in this host, talking to the
 * `@jini-ai/http-kit` attachment routes `daemon.ts` mounts. Replaces ~160 lines of hand-rolled
 * client upload code this example used to carry in `attachments.ts`.
 *
 * `''` as the base URL because `vite.config.ts` proxies `/api` to the daemon, so the page is already
 * same-origin with the endpoint. Every quota is the package default (20 MB per file, 10 files and
 * 50 MB per message), which is what the daemon side enforces too.
 *
 * One shared instance rather than one per pane, so a user who moves between the main app and a lab
 * page is held to one per-turn quota — the same behavior the previous module-level implementation
 * had.
 *
 * No pane adds composer slots, and only the desktop shell has a folder picker (`App.tsx` passes it
 * from the preload bridge), so both are declared as left out.
 */
const shared = createDaemonChatPaneProps(
  { baseUrl: '', fetch: (input, init) => globalThis.fetch(input, init) },
  { omit: ['composerSlots', 'workingDirectoryAccess'] },
);

const selectionSchema = z.object({
  agentId: z.string(), model: z.string().optional(), reasoning: z.string().optional(),
});

function readSetting(key: string): unknown {
  try {
    return JSON.parse(sessionStorage.getItem(key) ?? 'null');
  } catch {
    return undefined;
  }
}

function saveSetting(key: string, value: unknown) {
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Blocked storage must not prevent the picker from changing the active runtime.
  }
}

async function validateAttachments(attachments: readonly ChatAttachment[]) {
  const response = await fetchWithTimeout(
    { url: '/api/playground/pending-attachments', timeoutMs: FETCH_TIMEOUT_MS.QUICK },
    { init: {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refs: attachments.map(item => item.path) }),
    } },
  );
  if (!response.ok) throw new Error('Could not check staged files');
  const available = new Set(z.array(z.string()).parse(await response.json()));
  return attachments.filter(item => available.has(item.path));
}

function forPane(conversationId: string, selection: ChatPaneAgentSelection, directory: string) {
  const selectionKey = conversationId + ':selection';
  const directoryKey = conversationId + ':directory';
  const saved = selectionSchema.safeParse(readSetting(selectionKey)).data;
  const folder = readSetting(directoryKey);
  return {
    ...shared, conversationId, validateAttachments,
    initialSelection: saved ? {
      agentId: saved.agentId,
      ...(saved.model === undefined ? {} : { model: saved.model }),
      ...(saved.reasoning === undefined ? {} : { reasoning: saved.reasoning }),
    } : selection,
    initialWorkingDirectory: typeof folder === 'string' ? folder : directory,
    onSelectionChange: (next: ChatPaneAgentSelection) => saveSetting(selectionKey, next),
    onChangeWorkingDirectory: (next: string | null) => saveSetting(directoryKey, next),
  };
}

export const PLAYGROUND_DAEMON_CHAT_PANE_PROPS = { ...shared, forPane };
