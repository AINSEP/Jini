import type { ToolMetadataById } from '../tool-metadata-types.js';
import type { ToolApprovalPolicy } from '../contracts/site/tool-metadata-approval-policy.js';

export const toolMetadata = {
  // Undo for post/page edits and deletes (F7b option A, S6).
  "change_sets_list": {
    search: {
      keywords: "change history recent edits undo list revert log recorded pages posts set",
      queries: ['Show the last edits to our pages.', 'Find the change record for my last post edit.', 'List recent changes that can be undone.'],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "change_sets_revert": {
    title: 'Restore the previous content',
    summary: 'This replaces the current content with the selected earlier version.',
    search: {
      keywords: "change undo revert restore rollback previous version post page edit recorded set",
      queries: ['Undo this recorded edit to the About page.', 'Revert the selected change on this post.', 'Roll back this page change using its change id.'],
    },
    approval: { class: 'restore-over-existing', confirmation: 'policy' },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
