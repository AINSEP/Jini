import type { ToolMetadataById } from '../tool-metadata-types.js';
import type { ToolApprovalPolicy } from '../contracts/site/tool-metadata-approval-policy.js';

export const toolMetadata = {
  // Theme/media writes are undoable edits; the handler's own card asks for arbitrary site/picked-folder batches,
  // so 'policy' (exchange-only card answers) with an 'edit' class that never adds a second card.
  "image_transform": {
    title: "Resize or convert an image",
    summary: "This saves resized or converted copies of the chosen images.",
    search: {
      keywords: "image photo logo icon favicon resize scale crop rotate flip convert WebP PNG JPEG thumbnail social sizes picture ico avif og 1200x630 apple-touch compress optimize",
      queries: [
        "Make a favicon set from the site logo.",
        "Resize this image to 1200x630 for social sharing.",
        "Convert this photo to WebP.",
        "Create several thumbnail sizes from this photo.",
        "Tell me the size and format of this image file.",
        "Convert these images to webp.",
        "Create thumbnails of a photo.",
      ],
    },
    approval: { class: 'edit', confirmation: 'policy' },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
