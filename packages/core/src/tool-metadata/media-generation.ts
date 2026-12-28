import type { ToolMetadataById } from '../tool-metadata-types.js';
import type { ToolApprovalPolicy } from '../contracts/site/tool-metadata-approval-policy.js';

/** media-generation registration declarations; shared placement rationale is in the host aggregator.
 * Vocabulary stays vendor-neutral: named providers and models are the registering host's words. */
export const toolMetadata = {
  "media_generate_asset": {
    title: "Approve image generation",
    summary: "The image provider may charge for generating this asset.",
    search: {
      keywords: "image generate AI art artwork draw design logo banner illustration create picture prompt images generated generating created drawing make making",
      queries: [
        "Can you generate an image of a red bicycle for me?",
        "I need a logo — can you create one with AI?",
        "Generate a hero banner image for the homepage.",
        "Draw me an illustration of a mountain landscape.",
        "Can you make an AI image and add it to the media library?",
      ],
    },
    approval: { class: 'edit', confirmation: 'policy' },
  },
  "media_list_providers": {
    title: "List media generation providers",
    search: {
      keywords: "image video generation provider list configured saved credential key setup connection models which ai set up api available providers images videos",
      queries: [
        "Which image and video generation providers have a saved connection?",
        "Can you list the AI media vendors this site knows about?",
        "Is an image provider credential configured?",
        "Which image providers still need their API key?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
