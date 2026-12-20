import type { AgentToolDefinition as SharedAgentToolDefinition } from "@jini-ai/core";
import type { DeployOpsDescriptor, DeployOpsRegistry } from "@jini-ai/devops/deploy";
type AgentToolDefinition = SharedAgentToolDefinition & { inputSchema: Readonly<Record<string, unknown>> };
/** Data-only source snapshot for hermetic catalog construction; never used to authorize or import modules. */
function bundledDescriptors(read: BundledDescriptorReader, sourceRoot: string): readonly DeployOpsDescriptor[] {
  try {
    return read({ sourceRoot });
  } catch { return []; }
}
/** Reads the bundled deploy-ops descriptors from a plugin source root (injectable for tests). */
export type BundledDescriptorReader = (input: { sourceRoot: string }) => readonly DeployOpsDescriptor[];
const platformList = (platforms: readonly DeployOpsDescriptor[]) => {
  const labels = platforms.map(p => `${p.id} (${p.label})`).join(", ");
  return ` Platforms: ${labels || "none available; enable a hosting plugin under Agent Plugins"}.`;
};
type Example = NonNullable<AgentToolDefinition["inputExample"]>;
const EXAMPLE_TARGET = { target: "example-app" };
function exampleFor(platform: string | undefined, fields: Example = {}): Pick<AgentToolDefinition, "inputExample" | "usageNotes"> {
  return platform === undefined ? {} : {
    inputExample: { platform, ...fields },
    usageNotes: "Use an advertised platform and replace any example deployment target or secret names with real ones from that platform.",
  };
}

function platformFor(loaded: ReturnType<DeployOpsRegistry["list"]> | undefined, fallback: string | undefined, capability: "deploy" | "listTargets") {
  return loaded ? loaded.find(item => typeof item.module[capability] === "function")?.descriptor.id : fallback;
}

/** Build schemas from the loaded registry. O(platforms + eight tools); a missing registry uses bundled data only. */
export function getDeployOpsAgentToolCatalog(required: {
  registry?: DeployOpsRegistry; sourceRoot: string; readBundledDescriptors: BundledDescriptorReader;
  maxWaitSeconds: number; readPermission: string; writePermission: string;
  secretNameDescription: string; unsetSecretDescription: string;
}, _optional = {}): AgentToolDefinition[] {
  const { registry, maxWaitSeconds: MAX_WAIT_SECONDS, readPermission } = required;
  const loaded = registry?.list();
  const platforms = loaded ? loaded.map(p => p.descriptor) : bundledDescriptors(required.readBundledDescriptors, required.sourceRoot);
  const ids = platforms.map(p => p.id);
  const listed = platformList(platforms);
  // Secrets are an optional adapter verb set, so their tools advertise only adapters that export it
  // (github-actions has none). Bundled data cannot say which do; the handler refuses the rest.
  const secrets = loaded ? loaded.filter(p => typeof p.module.listSecrets === "function").map(p => p.descriptor) : platforms;
  const secretsListed = registry ? platformList(secrets) : " Platforms: whichever deploy platforms have a secrets adapter.";
  const common = ` Unknown platforms, ambiguous labels, blocked hosts, cancellation, and provider refusals such as HTTP 401 or 403 can also raise ToolInputError. For rejected authentication, use custom_credential_verify.`;
  const base = { platform: { type: "string", enum: ids }, target: { type: "string", minLength: 1, maxLength: 200, description: "App name or owner/repo, as required by the platform." }, credentialLabel: { type: "string", minLength: 1, maxLength: 200 }, runId: { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$" }, branch: { type: "string", minLength: 1, maxLength: 200 } };
  const definition = ({ name, description, properties, required, example }: { name: string; description: string; properties: Record<string, unknown>; required: string[]; example: ReturnType<typeof exampleFor> }, _options = {}): AgentToolDefinition => ({ name, purpose: description.split("\n", 1)[0]!, description: description + common + listed, sideEffects: "none", authorization: { permission: readPermission }, inputSchema: { type: "object", additionalProperties: false, properties, required }, ...example });
  const target = exampleFor(ids[0], EXAMPLE_TARGET);
  return [
    definition({ name: "deployment_ops_status", description: `Check a hosted app's health or workflow status.
Use when: You need the current state of a particular app or workflow run.
Don't use when: You need error details. Use deployment_ops_logs. To poll for a terminal state, use deployment_ops_wait.
Arguments: Pass platform and target. credentialLabel, runId, and branch are optional; select a run where supported.
Returns: platform, target, state, summary, items, checkedAt, and an optional run URL. Missing credentials can return executed:false and credentialSetup.
Side effects: Reads the hosting platform.
Fails when: ToolInputError for invalid input, unavailable platform support, or rejected provider requests.`, properties: base, required: ["platform", "target"], example: target }),
    definition({ name: "deployment_ops_logs", description: `Read bounded logs for a hosted app or deployment workflow.
Use when: You need the errors behind a crash or failed deployment.
Don't use when: You only need the current state. Use deployment_ops_status.
Arguments: Pass platform and target. credentialLabel, runId, branch, and limit are optional. limit defaults to 100 and accepts 1 through 500.
Returns: platform, target, lines (message, optional at/source/level), and truncated. Workflow adapters may return annotations and failed steps. Missing credentials can return executed:false and credentialSetup.
Side effects: Reads the hosting platform.
Fails when: ToolInputError for invalid input, unavailable platform support, or rejected provider requests.`, properties: { ...base, limit: { type: "integer", minimum: 1, maximum: 500, clamp: true, default: 100 } }, required: ["platform", "target"], example: target }),
    definition({ name: "deployment_ops_wait", description: `Wait for a hosted app or workflow to reach a requested state.
Use when: You want to wait for a healthy app or a finished workflow and report the last observation.
Don't use when: You need a single status check. Use deployment_ops_status. To start a deployment, use deployment_ops_deploy.
Arguments: Pass platform, target, and until (healthy or finished). Optionally pass credentialLabel, runId, branch, and timeoutSeconds (default 180).
Returns: reached, waitedSeconds, polls, and last. A timeout returns reached:false. Finished includes healthy, failing, and stopped states. Missing credentials can return executed:false and credentialSetup.
Side effects: Polls the hosting platform without changing the deployment.
Fails when: ToolInputError for invalid input, unavailable platform support, or rejected provider requests.`, properties: { ...base, until: { type: "string", enum: ["healthy", "finished"] }, timeoutSeconds: { type: "integer", minimum: 10, maximum: MAX_WAIT_SECONDS, default: 180 } }, required: ["platform", "target", "until"], example: exampleFor(ids[0], { ...EXAMPLE_TARGET, until: "healthy" }) }),
    definition({ name: "deployment_ops_list_targets", description: `List targets on a hosting platform.
Use when: You need the available app names or target IDs before checking a deployment.
Don't use when: You already have a target and want its health. Use deployment_ops_status.
Arguments: Pass platform and optionally credentialLabel and org.
Returns: platform and targets with id, name, and optional state. Missing credentials can return executed:false and credentialSetup.
Side effects: Reads the hosting platform.
Fails when: ToolInputError if the platform lacks target listing, input is invalid, or the provider refuses access. If listing is unavailable, supply a target to deployment_ops_status.`, properties: { platform: base.platform, credentialLabel: base.credentialLabel, org: { type: "string", minLength: 1, maxLength: 200, description: "Optional organization slug." } }, required: ["platform"], example: exampleFor(platformFor(loaded, ids[0], "listTargets")) }),
    {
      name: "deployment_ops_deploy",
      purpose: "Start a hosted server app deployment.",
      description: `Start a hosted server app deployment.
Use when: You want to ship or redeploy an app on a supported hosting platform.
Don't use when: You only need to check a rollout. Use deployment_ops_status or deployment_ops_wait. For rendered static site publication, use deployment_execute_static_publish.
Arguments: Pass platform and target, plus optional ref, workflowFile, and credentialLabel. Workflow-based platforms use the repository holding the workflow as target.
Returns: platform, target, started, summary, and optionally runId, sha, machineIds, image, or url. started:true confirms acceptance. Use deployment_ops_wait to observe completion. Missing credentials can return executed:false and credentialSetup.
Side effects: May dispatch a deployment on the hosting platform. If the connection drops during dispatch, check deployment_ops_status before retrying.
Fails when: ToolInputError for malformed input, unsupported or unknown platforms, ambiguous credentials, blocked hosts, provider errors including rejected HTTP 401/403, malformed adapter results, or cancellation.${listed}`,
      sideEffects: "mutates-durable-state",
      authorization: { permission: required.writePermission },
      inputSchema: { type: "object", additionalProperties: false, properties: { platform: base.platform, target: base.target, ref: { type: "string", minLength: 1, maxLength: 200, description: "Branch, tag or commit, as the platform supports; the hosting plugin's skill says which." }, workflowFile: { type: "string", description: "Optional workflow filename from an installed, active deployment config. Required when several workflows are declared." }, credentialLabel: base.credentialLabel }, required: ["platform", "target"] },
      ...exampleFor(platformFor(loaded, ids[0], "deploy"), EXAMPLE_TARGET),
    },
    ...secretTools({ platforms: secrets.map(p => p.id), target: base.target, credentialLabel: base.credentialLabel, listed: secretsListed, readPermission: required.readPermission, writePermission: required.writePermission, secretNameDescription: required.secretNameDescription, unsetSecretDescription: required.unsetSecretDescription }),
  ];
}
/** Generic host-secrets tools; vendors are the bundled deployment plugins' adapters, never per-vendor tools. O(1). */
function secretTools(required: { platforms: string[]; target: Record<string, unknown>; credentialLabel: Record<string, unknown>; listed: string; readPermission: string; writePermission: string; secretNameDescription: string; unsetSecretDescription: string }): AgentToolDefinition[] {
  const { platforms, target, credentialLabel, listed } = required;
  const name = { type: "string", pattern: "^[A-Za-z_][A-Za-z0-9_]{0,127}$", description: required.secretNameDescription };
  const common = " ToolInputError also covers invalid input, unsupported adapters, ambiguous credentials, blocked hosts, provider refusals, and cancellation.";
  const targetProps = { platform: { type: "string", enum: platforms }, target, credentialLabel };
  return [
    {
      name: "deployment_ops_list_secrets",
      purpose: "List the names of secrets configured on a hosted app.",
      description: `List the names of secrets configured on a hosted app.
Use when: You want to check whether an environment variable is configured.
Don't use when: You want to add or replace a secret. Use deployment_ops_set_secret.
Arguments: Pass platform and target, plus optional credentialLabel.
Returns: platform, target, secrets with name and optional digest and updatedAt, truncated, appliesOn, supportsStaging, and deployNeeded. Missing credentials can return executed:false and credentialSetup.
Side effects: Reads secret metadata.
Fails when: ToolInputError for invalid input, unavailable platform support, or rejected provider requests.${common}${listed}`,
      sideEffects: "none",
      authorization: { permission: required.readPermission },
      inputSchema: { type: "object", additionalProperties: false, properties: targetProps, required: ["platform", "target"] },
      ...exampleFor(platforms[0], EXAMPLE_TARGET),
    },
    {
      name: "deployment_ops_set_secret",
      purpose: "Add or replace a secret on a hosted app.",
      description: `Add or replace a secret on a hosted app.
Use when: You want to enter a new value in a masked card, copy this site's key, or copy a secret already on the same target.
Don't use when: You want to inspect configured names. Use deployment_ops_list_secrets. To remove one, use deployment_ops_unset_secret.
Arguments: Pass platform, target, name, and source. Use source.kind typed for a secure card, site-key for the site's key (requires permission), or secret with source.name for a copy. Optional credentialLabel and dryRun. Keep values out of tool input.
Returns: platform, target, name, source, comparison, changed, fingerprint, fingerprintKind, appliesOn, supportsStaging, deployNeeded, optional version or dryRun, and summary or cancellation details. The secure card can return a shorter cancellation or failure result. Missing credentials can return executed:false and credentialSetup.
Side effects: Writes a secret after comparison and, if it may replace an existing value, human confirmation. An identical value or dryRun skips the write. If deployNeeded is true, use deployment_ops_deploy.
Fails when: DEPLOY_OPS_NO_CONFIRMATION_CHANNEL when required confirmation cannot be shown. ToolInputError for invalid input, an unavailable or unsupported source, or a missing confirmation callback.${common}${listed}`,
      sideEffects: "mutates-durable-state",
      authorization: { permission: required.writePermission },
      inputSchema: { type: "object", additionalProperties: false, properties: {
        ...targetProps, name,
        source: { type: "object", additionalProperties: false, description: "Where the server reads the value. kind 'typed' opens a secure card and takes no value; kind 'site-key' takes no name; kind 'secret' requires name (another secret on the same target).", properties: { kind: { type: "string", enum: ["site-key", "secret", "typed"] }, name }, required: ["kind"] },
        dryRun: { type: "boolean", default: false, description: "Only compare and report; write nothing." },
      }, required: ["platform", "target", "name", "source"] },
      ...exampleFor(platforms[0], { ...EXAMPLE_TARGET, name: "EXAMPLE_KEY", source: { kind: "secret", name: "EXAMPLE_SOURCE_KEY" }, dryRun: true }),
    },
    {
      name: "deployment_ops_unset_secret",
      purpose: "Remove a secret from a hosted app.",
      description: `${required.unsetSecretDescription}${listed}
Use when: You want to remove a named environment variable from the app.
Don't use when: You want to replace its value. Use deployment_ops_set_secret. For the list of names, use deployment_ops_list_secrets.
Arguments: Pass platform, target and name, plus optional credentialLabel.
Returns: platform, target, name, removed, appliesOn, supportsStaging, deployNeeded, and optional version, summary, or cancellation details. Missing credentials can return executed:false and credentialSetup.
Side effects: Removes the named secret after confirmation and a fresh version check. If deployNeeded is true, use deployment_ops_deploy.
Fails when: DEPLOY_OPS_NO_CONFIRMATION_CHANNEL when required confirmation cannot be shown. ToolInputError when confirmation is unavailable, the provider cannot identify the current version, or it changes before deletion.${common}`,
      sideEffects: "deletes-durable-state",
      authorization: { permission: required.writePermission },
      inputSchema: { type: "object", additionalProperties: false, properties: { ...targetProps, name }, required: ["platform", "target", "name"] },
      ...exampleFor(platforms[0], { ...EXAMPLE_TARGET, name: "EXAMPLE_KEY" }),
    },
  ];
}
