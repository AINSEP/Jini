/**
 * @module create-daemon-chat-pane-props
 *
 * The props that connect a bare `ChatPane` to one daemon in one call. Server half:
 * `chatPaneRoutes` in `@jini-ai/daemon/http`.
 *
 * ```tsx
 * const daemonProps = createDaemonChatPaneProps({ baseUrl: '' }, { omit: ['composerSlots'] });
 * // …
 * <ChatPane transport={transport} {...daemonProps} />
 * ```
 *
 * There is no default for `workingDirectoryAccess` or `composerSlots`, since both depend on the
 * host: a desktop host passes its preload bridge (see `examples/reference-desktop`), and a browser
 * host can use `createBrowserWorkingDirectoryAccess` from `@jini-ai/admin`.
 */
import { createDaemonAttachmentUploader } from './create-daemon-attachment-uploader.js';
import { createDaemonRuntimeAccess, type DaemonConnection } from './create-daemon-runtime-access.js';
import type { ChatPaneControlProp, ChatPaneProps } from './types.js';

export type DaemonChatPaneProps = Pick<ChatPaneProps, ChatPaneControlProp | 'omittedControls'>;

export interface CreateDaemonChatPanePropsOptions {
  /** Replaces a default, or supplies a control that has none. */
  readonly overrides?: Pick<ChatPaneProps, ChatPaneControlProp>;
  /** Leaves these controls out on purpose; `ChatPane` then does not warn about them. */
  readonly omit?: readonly ChatPaneControlProp[];
}

/** Build the result once (module scope or `useMemo`): see `createDaemonRuntimeAccess`. */
export function createDaemonChatPaneProps(
  connection: DaemonConnection,
  { overrides = {}, omit = [] }: CreateDaemonChatPanePropsOptions = {},
): DaemonChatPaneProps {
  const props: DaemonChatPaneProps = {
    runtimeAccess: createDaemonRuntimeAccess(connection),
    uploadAttachments: createDaemonAttachmentUploader(connection),
    ...overrides,
  };
  for (const name of omit) delete props[name];
  return omit.length === 0 ? props : { ...props, omittedControls: omit };
}
