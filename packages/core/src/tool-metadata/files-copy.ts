import type { ToolMetadataById } from '../tool-metadata-types.js';
import type { ToolApprovalPolicy } from '../contracts/site/tool-metadata-approval-policy.js';

/** One copy recipe surface; site files reuse the exact-batch fs writer approval exchange. */
export const toolMetadata = {
  files_copy: {
    search: {
      keywords: "files copy import assets picked local site theme media url folder glob fonts images transfer documents library private",
      queries: [
        "Copy images from the picked folder into my theme.",
        "Copy a folder of fonts and images with a glob.",
        "Copy these image and font URLs into the site assets folder.",
        "Save documents from the picked folder to the private Library.",
        "Save a site file to the assistant Library.",
      ],
    },
    approval: { class: 'edit', confirmation: 'policy' },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
