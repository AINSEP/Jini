import type { ToolMetadataById } from '../tool-metadata-types.js';
import type { ToolApprovalPolicy } from '../contracts/site/tool-metadata-approval-policy.js';

export const toolMetadata = {
  // Resource nouns (form/page/post) let requests such as "copy that form" find this generic verb.
  "content_duplicate": {
    search: {
      keywords: "copy duplicate clone reuse replicate draft page post form image media asset",
      queries: [
        "Make a draft copy of this existing page.",
        "Duplicate this form so I can start from the same fields.",
        "Use the same picture in a new library entry with different alt text.",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
