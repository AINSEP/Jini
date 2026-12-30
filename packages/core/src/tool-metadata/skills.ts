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
  "skills_check_update": {
    search: {
      keywords: "skill update check newer version outdated upstream changes diff GitHub",
      queries: [
        "Is this skill up to date?",
        "What changed in this skill on GitHub?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "skills_update": {
    search: {
      keywords: "update upgrade skill apply newer version from GitHub",
      queries: [
        "Update this skill to the latest version.",
        "Apply the skill update I just checked.",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
