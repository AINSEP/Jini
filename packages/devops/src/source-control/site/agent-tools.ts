import { arg, defineTool, type AgentToolDefinition } from "@jini-ai/core";
import { executeCommitSchema } from "./commit-schema.js";

const NO_INPUT_SCHEMA = arg.object({ description: "Uses the current workspace's source-control configuration.", properties: {} });

// Evidence: tool-registrations.ts, buildSourceControlRegistrations, previewSourceControlCommit,
// executeSourceControlCommit and buildCommitOutcomeResult. commit-target.ts validates repository targets.
export function createSourceControlAgentToolCatalog({ credentialSaveToolId }: { credentialSaveToolId: string }, _optional: Record<string, never> = {}): AgentToolDefinition[] {
  return [
    defineTool({
      name: "source_control_get_capabilities",
      purpose: "List source-control hosts, saved connection labels, and which hosts support committing.",
      description: `Report this workspace's source-control hosts and commit capabilities.
Use when: The user asks where they can commit, which hosts support folders, or whether a credential is configured.
Don't use when: The user has chosen a destination and wants an export preview or commit. Use source_control_execute_commit.
Arguments: Pass an empty input. For a missing credential, first open credential_copy_from_project so the user can select a saved key or enter a new one. If the picker is unavailable, call ${credentialSaveToolId} with kind source-control. Keep tokens out of chat.
Returns: Read providers[].providerId, commitSupported, supportsFolder, configured and savedCredentials. A configured credential indicates presence only. Only enabled providers can support committing.
Side effects: Reads provider and credential metadata without decrypting credentials, contacting the Git host, or changing any settings.
Fails when: A nonempty input is refused or the caller lacks source-control.read. Credential and provider lookup failures can also prevent the list.`,
      sideEffects: "none",
      authorization: { permission: "source-control.read" },
      inputSchema: NO_INPUT_SCHEMA,
      inputExample: {},
    }),
    defineTool({
      name: "source_control_execute_commit",
      purpose: "Preview or commit the active theme's static export to a chosen Git repository.",
      description: `Package the active theme and commit it to a repository using its saved credential.
Use when: The user wants an export preview or an approved repository commit. Preview with dryRun: true before requesting a real commit.
Don't use when: The user is still choosing a supported Git host or checking connection setup. Use source_control_get_capabilities.
Arguments: Use a providerId with commitSupported from source_control_get_capabilities. Confirm repository root or a named folder with the user if the destination is unclear. Folder commits require supportsFolder. A real commit requires human approval.
Returns: A preview reports fileCount, totalBytes, paths and entryPath with committed: false. On success report commitSha, commitUrl, entryPath, filesDeleted and divergedPaths.
Side effects: A dry run packages files locally. A real commit writes generated files and can remove unchanged stale paths previously managed there. It preserves unrelated files, edited stale files and paths outside the selected folder. Credentials stay private.
Fails when: Invalid targets or unknown hosts raise ToolInputError. Unsupported folders, missing credentials or providers, and commit failures return committed: false with the reason or provider outcome.`,
      // Genuinely consequential (pushes a real commit into someone's actual git history using a
      // write-scoped external credential) — classified accordingly, cross-checked against
      // `sourceControlDerivedRisk` below at build time. Deliberately carries NO `actorClassRule` — see
      // this file's header for why the MCP-UI held-open exchange gate needs none.
      sideEffects: "mutates-durable-state",
      authorization: { permission: "source-control.commit" },
      inputSchema: executeCommitSchema,
      inputExample: { provider: "example-provider", owner: "example-owner", repo: "example-site", commitMessage: "Export site", dryRun: true },
      usageNotes: "Use a provider ID with commitSupported from source_control_get_capabilities, and the repository the user selected.",
    }),
  ];
}
