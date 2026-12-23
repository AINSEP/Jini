import type { ToolMetadataById } from '../tool-metadata-types.js';
import type { ToolApprovalPolicy } from '../contracts/site/tool-metadata-approval-policy.js';

/** One copy recipe surface; site files reuse the exact-batch fs writer approval exchange. */
export const toolMetadata = {
  files_copy: {
    title: "Copy files",
    summary: "This copies the chosen files to their destination and may replace files that are already there.",
    search: {
      keywords: "files copy import assets picked local site theme media url folder glob fonts images transfer documents library private custom overwrite rename save document markdown pdf docx brand",
      queries: [
        "Copy images from the picked folder into my theme.",
        "Copy a folder of fonts and images with a glob.",
        "Copy these image and font URLs into the site assets folder.",
        "Save documents from the picked folder to the private Library.",
        "Save a site file to the assistant Library.",
        "Import local assets into the site without Bash.",
        "Download an image URL into the media library.",
      ],
    },
    approval: { class: 'edit', confirmation: 'policy' },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
