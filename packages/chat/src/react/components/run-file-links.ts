import { createContext, useContext, type MouseEventHandler } from 'react';

/** Host-owned records, indexed by run and then opaque file ID. Supply an open action
 * bound to each saved file. The chat never gives the action a path or URL.
 * Markdown example: [Download](#run-file/report). Remove the record to revoke access. */
export type RunFileActions = ReadonlyMap<string, ReadonlyMap<string, () => void>>;
export const RunFileActionsContext = createContext<RunFileActions | undefined>(undefined);
export const FileRunContext = createContext<string | undefined>(undefined);

/** Resolve again on click so even a previously rendered link sees a removed record. */
export function useRunFileClick(href: string): MouseEventHandler<HTMLAnchorElement> | undefined {
  const runId = useContext(FileRunContext);
  const actions = useContext(RunFileActionsContext);
  const fileId = /^#run-file\/([a-zA-Z0-9_-]{1,128})$/.exec(href)?.[1];
  if (!runId || !actions || !fileId) return undefined;
  return event => {
    if (event.defaultPrevented || event.button !== 0) return;
    event.preventDefault();
    actions.get(runId)?.get(fileId)?.();
  };
}
