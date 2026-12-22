import type { ToolMetadataById } from '../tool-metadata-types.js';
import type { ToolApprovalPolicy } from '../contracts/site/tool-metadata-approval-policy.js';

/** source-control registration declarations; shared placement rationale is in the host aggregator. */
export const toolMetadata = {
  "source_control_execute_commit": {
    title: 'Publish site files to your repository',
    summary: 'This commits the active theme’s static copy to the selected repository folder and may remove unchanged stale files previously managed there. Other folders and unrelated files are preserved. The root index.html lists the theme and its pages; existing hosting URLs may need configuration.',
    search: {
      keywords: "git commit push export site theme generated static files repo repository branch folder publish my to a the code changes",
      queries: [
        "Commit the current site export to my Git repository.",
        "Push the generated site files to the release branch.",
        "Export the active theme into the static folder and commit the changes.",
        "Preview which files a commit of the site would contain.",
      ],
    },
    approval: { class: 'publish', confirmation: 'policy', rule: 'export-commit' },
  },
  // --- source control --------------------------------------------------------------------------------------
  // Connection-status questions distinguish source-control capabilities from deployment operations.
  "source_control_get_capabilities": {
    title: "Check Git host connections",
    search: {
      keywords: "git source control connected setup check credentials repository hosts providers connection folder support ready can I commit",
      queries: [
        "Is a repository host connected for source control?", "Is git set up for this site yet?", "Which repository host is connected?", "Are my source control credentials ready?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
