import type { ToolMetadataById } from '../tool-metadata-types.js';
import type { ToolApprovalPolicy } from '../contracts/site/tool-metadata-approval-policy.js';

/** skills registration declarations; shared placement rationale is in ./index.ts. */
export const toolMetadata = {
  "skills_install": {
    search: {
      keywords: "install skill add GitHub skills new repo repository url agent SKILL.md from",
      queries: [
        "Install this skill from GitHub.",
        "Add this skill so the assistant can use it.",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
