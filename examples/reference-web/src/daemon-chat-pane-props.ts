import { createDaemonChatPaneProps } from '@jini-ai/chat/react';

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
export const PLAYGROUND_DAEMON_CHAT_PANE_PROPS = createDaemonChatPaneProps(
  { baseUrl: '', fetch: (input, init) => globalThis.fetch(input, init) },
  { omit: ['composerSlots', 'workingDirectoryAccess'] },
);
