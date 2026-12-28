import { createElement, type ChangeEvent } from 'react';
import { buildAgentListHandleMap } from '@jini-ai/core/agent-handles';

import type { DataTableColumn } from '../../../react/components/DataTable.js';
import type { AdminComment, CommentModerationAction, CommentStatus } from '../../../core/ports/comments.js';
import { truncate, type RowActionState } from '../../rules.js';
import type { CommentsTranslator } from '../../messages.en.js';
import { QueueActionsCell } from '../components/QueueActionsCell.js';
// Statement-level `import type` on purpose: QueueSection.tsx imports this file's hooks, and under
// `verbatimModuleSyntax` an inline `import { type QueueSectionProps }` is emitted as `import {} from`,
// which still loads the component module and makes the two files a runtime cycle.
import type { QueueSectionProps } from '../components/QueueSection.js';
import { useWiredCommentQueue } from './use-comment-queue.hooks.js';
import { useCommentsTranslation } from './CommentsPorts.hooks.js';

import { formatTimestamp } from '@jini-ai/core/text';
import { distinctRowNames } from "../../../core/distinct-row-names.js";
export function useQueueSection(props: QueueSectionProps, _optional: Record<string, never> = {}) {
  const contextT = useCommentsTranslation();
  const useQueue = props.useCommentQueueHook ?? useWiredCommentQueue;
  const queue = useQueue({ permissions: props.permissions });
  return { ...queue, t: props.t ?? contextT,
    purgeBusy: queue.pendingPurge !== null && queue.stateFor(queue.pendingPurge.id).busy,
    onCancelPurge: () => queue.setPendingPurge(null) };
}
export function useQueueToolbar({ onStatusChange }: { onStatusChange: (status: CommentStatus) => void }, _optional: Record<string, never> = {}) {
  return { onChange: (event: ChangeEvent<HTMLSelectElement>) => onStatusChange(event.target.value as CommentStatus) };
}
/** Builds the `DataTable` column descriptors. A plain function rather than a closure declared
 *  inside `QueueTable`'s body — it doesn't need to be a hook-scoped closure, only the values
 *  already threaded through its parameters. */
export function queueColumns(props: {
  permissions: readonly string[];
  status: CommentStatus;
  stateFor: (id: string) => RowActionState;
  t: CommentsTranslator;
  onModerate: (comment: AdminComment, action: CommentModerationAction) => void;
  onRequestPurge: (comment: AdminComment) => void;
  handleForRow: (commentId: string) => string;
  /** The author name each row's menu uses, numbered when one author has several comments. */
  nameForRow?: (commentId: string) => string;
  /** IANA zone the Created column renders in; resolved by the browser-side hook, never inside core. */
  viewerTimeZone: string;
}, _optional: Record<string, never> = {}): DataTableColumn<AdminComment>[] {
  return [
    { key: "author", header: props.t("Author"), cell: (comment) => comment.authorName },
    { key: "comment", header: props.t("Comment"), cell: (comment) => truncate({ text: comment.bodyText, max: 120 }) },
    {
      key: "status",
      header: props.t("Status"),
      cell: (comment) => createElement('span', { className: `status status-${comment.status}` }, props.t(comment.status)),
    },
    { key: "depth", header: props.t("Depth"), cell: (comment) => comment.depth },
    { key: "created", cellClassName: "date-cell", header: props.t("Created"), cell: (comment) => formatTimestamp({ iso: comment.createdAt }, { viewerTimeZone: props.viewerTimeZone }) },
    {
      key: "actions",
      header: props.t("More"),
      cell: (comment) => createElement(QueueActionsCell, {
        comment, rowName: props.nameForRow?.(comment.id), agentHandleBase: props.handleForRow(comment.id), permissions: props.permissions,
        status: props.status, rowState: props.stateFor(comment.id), t: props.t,
        onModerate: props.onModerate, onRequestPurge: props.onRequestPurge,
      }),
    },
  ];
}

export function useQueueTable(props: {
  items: readonly AdminComment[]; permissions: readonly string[]; status: CommentStatus;
  stateFor: (id: string) => RowActionState; t: CommentsTranslator;
  onModerate: (comment: AdminComment, action: CommentModerationAction) => void;
  onRequestPurge: (comment: AdminComment) => void;
}, _optional: Record<string, never> = {}) {
  // Rows page in over "Load more", so handles are derived fresh each render from whichever rows
  // are currently on screen — same per-row-id lookup `Database.tsx`'s `TimelineBody` uses, needed
  // because `DataTable`'s `cell` callback only receives the row, not its index.
  const handleById = buildAgentListHandleMap({ prefix: "comments-row", ids: props.items.map((comment) => comment.id) });

  // The browser is the host boundary for viewer-local time: core's formatTimestamp takes the zone explicitly.
  const viewerTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const nameById = distinctRowNames({ rows: props.items, id: comment => comment.id, name: comment => comment.authorName });
  return { columns: queueColumns({ ...props, handleForRow: commentId => handleById.get(commentId)!, nameForRow: commentId => nameById.get(commentId)!, viewerTimeZone }) };
}
