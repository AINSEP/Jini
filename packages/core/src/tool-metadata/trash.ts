import type { ToolMetadataById } from '../tool-metadata-types.js';
import type { ToolApprovalPolicy } from '../contracts/site/tool-metadata-approval-policy.js';

/** trash registration declarations; shared placement rationale is in the host aggregator. */
export const toolMetadata = {
  "trash_item": {
    title: "Move an item to Trash",
    summary: "This moves the selected item to the Trash, where it can be restored.",
    search: {
      keywords: "delete remove trash menu form submission navigation header footer recover reversible get rid of menus submissions entry entries spam nav",
      queries: [
        "How do I delete a navigation menu from the footer?",
        "Can you remove the old menu in the header?",
        "I want to delete a menu by moving it to the Trash so I can restore it later.",
      ],
    },
    approval: { class: 'trash', confirmation: 'policy' },
  },
  "trash_list_items": {
    search: {
      keywords: "trash bin recycle deleted items browse list recently removed pending expiry files whats what's show empty permanently delete purge",
      queries: [
        "What is in the Trash right now?",
        "List the pages I recently deleted.",
        "When will this deleted item be removed from the recycle bin?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "trash_restore_item": {
    search: {
      keywords: "recover undelete restore deleted bring back undo removed page post image trash get delete",
      queries: [
        "Bring back the page I accidentally deleted.",
        "Restore this image from the Trash.",
        "Undo the removal of this menu.",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
