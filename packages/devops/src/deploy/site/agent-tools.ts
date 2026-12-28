/**
 * @file The Deployments domain's agent-tool catalog (2026-08-15 — closes the "the owner can deploy
 * by typing CLI commands, but cannot ask the assistant to do it" gap: none of the 21 existing
 * `assistant/tool-registrations.ts` domains covered the Deployment panel's export and Dockerfile
 * actions at all).
 *
 * Purpose:
 * A static catalog describing every agent-callable tool this domain exposes and the permission each
 * one carries. All five entries here are wired (`tool-registrations.ts` in this directory) — unlike
 * `features/recovery/agent-tools.ts` or `features/database/agent-tools.ts`, this catalog has no
 * excluded, token-gated, or otherwise-dangerous entry: an export writes a static COPY (never touches
 * the running site's own database or content), and a Dockerfile edit writes one build file that
 * still needs a human to run `docker build`/`docker push` in a terminal — neither operation is the
 * kind of irreversible cross-domain mutation ADR-041/ADR-045 reserve for a human-only lever.
 *
 * How it relates to the project:
 * The server-side tool filter (ADR-014) consumes this catalog to decide which tool names an agent
 * session may see at all; `tool-registrations.ts`'s handlers, each wrapping an existing HTTP route's
 * own domain logic (`features/deployments/export-run.ts`, `features/deployments/dockerfile.ts`),
 * enforce the actual permission checks at call time — this module declares shape only, no I/O.
 *
 * Architectural role:
 * `features/deployments` domain logic. No dependencies.
 */

import type { AgentToolDefinition } from "@jini-ai/core";

/** No arguments — shared by every parameterless read tool in this catalog. */
const NO_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [],
  properties: {},
} as const;

/** `deployment_trigger_export`'s input. Both fields optional — omitting either reproduces the HTTP
 *  route's own defaults (`clean:false`, no base-path rewrite). Neither field is a filesystem path;
 *  `outputDir` is never caller-controllable (see `export-run.ts`'s `startExportRun`, which reads
 *  `RouteDeps.exportOutputRootDir` rather than accepting one). */
const TRIGGER_EXPORT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [],
  properties: {
    basePath: {
      type: "string",
      description:
        "Set this ONLY when the destination host serves the site from a subpath (for example a repository-named path, host/reponame) — it must exactly match that subpath (e.g. \"/reponame\"), or every exported asset (CSS, JS, images) will 404 once served from it. Leave unset when the site is served from a domain root, including a custom domain — setting it then would incorrectly prefix every link.",
    },
    clean: {
      type: "boolean",
      description:
        "Set to true to wipe the export output directory before writing, when a previous export's leftover files would otherwise cause the run to be refused as 'not empty'. Defaults to false, which refuses to export into a non-empty directory rather than silently deleting unknown files.",
    },
  },
} as const;

/** `deployment_set_dockerfile`'s input. There is no path field: the write always targets the
 *  repo-root Dockerfile and nothing else (`dockerfile.ts`'s own path-safety argument).
 *
 *  `ifMatch` is REQUIRED, not optional (2026-08-15, Terra audit finding C5, owner-decided strict —
 *  see `writeDockerfileSourceWithIfMatch`'s own doc in `dockerfile.ts` for the full decision
 *  record). A human editing the same file in the admin UI's Dockerfile tab is a real, concurrent
 *  second writer this tool cannot see coming; requiring `ifMatch` in the schema itself — not just
 *  checking it at runtime — is what forces a model calling this tool to have called
 *  `deployment_get_dockerfile` first and to be reasoning from CURRENT contents, rather than
 *  silently overwriting whatever a human just saved. */
const SET_DOCKERFILE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["contents", "ifMatch"],
  properties: {
    contents: {
      type: "string",
      description:
        "The full replacement contents of the repo-root Dockerfile. This REPLACES the entire file — call deployment_get_dockerfile first if you need to preserve or build on its current contents. Not validated as Dockerfile syntax; an invalid Dockerfile is written as-is.",
    },
    ifMatch: {
      type: "string",
      description:
        "The 'etag' from the most recent deployment_get_dockerfile call (or from this tool's own previous response). Required — proves this write is based on the file's CURRENT contents, not a stale copy a human may have since changed in the admin UI. If the Dockerfile changed since that etag was read, this call is refused with a conflict describing what changed; call deployment_get_dockerfile again, reconcile your intended edit against the NEW current contents, and retry with the fresh etag it returns.",
    },
  },
} as const;

/**
 * The Deployments domain's fixed agent-tool catalog.
 *
 * @complexity O(1) — a fixed, statically-defined list.
 * @overallScore 100
 */
export const deploymentsAgentToolCatalog: AgentToolDefinition[] = [
  {
    name: "deployment_trigger_export",
    purpose: "Start a background static export of the site's public pages and assets to disk.",
    description: `Starts a background full static export of this site to disk, writing a self-contained static copy (HTML, CSS, JS, and assets) without checkout, admin UI, or assistant endpoints.
Use when: Building a static export bundle on disk for a static host, optionally rewriting links for a subpath or wiping a previous export directory first.
Don't use when: Checking whether a static export would fail or drop links without writing persistent files — use deployment_diagnose_static_export instead; checking progress or results of a started export — use deployment_get_export_status instead; publishing directly to a remote host — use deployment_execute_static_publish instead; editing Docker build config — use deployment_set_dockerfile instead.
Arguments: Both optional — basePath (string subpath such as "/reponame" ONLY when the destination serves from a subpath; omit for root or custom domains) and clean (boolean, defaults to false; pass true to clear existing files in the server's configured export output directory before exporting). Output directory is server-configured and not caller-controllable.
Returns: Immediate "running" ExportRunSnapshot {status: "running", startedAtIso, finishedAtIso: null, outputDir}. Because export runs asynchronously (seconds to minutes), poll deployment_get_export_status to observe completion, counts, and failures.
Side effects: Reserves the process-local single-flight export slot and writes exported static files into the configured export output directory (wiping prior output first if clean is true). Never modifies the running site's database, content, or Dockerfile.
Fails when: Caller lacks system.export (ToolPermissionDeniedError), another export or diagnostic is already running in this process (code ALREADY_RUNNING), or input/clean/basePath have invalid types (ToolInputError). Export-time failures (such as a non-empty outputDir when clean is false) settle asynchronously into status "errored" on deployment_get_export_status.
Keywords: static export, build static site, export html files. Example requests: "Export my website as static HTML files." "Run a clean static export for hosting under /docs."`,
    sideEffects: "mutates-durable-state",
    authorization: { permission: "system.export" },
    inputSchema: TRIGGER_EXPORT_SCHEMA,
    inputExample: {},
  },
  {
    name: "deployment_diagnose_static_export",
    purpose: "Run a disposable static-export preflight check to report failed routes, failed assets, and dropped links.",
    description: `Runs a disposable static export in temporary storage to report what a static export or publish of this site would fail, skip, or drop, without publishing or writing persistent output files.
Use when: Checking a site for broken routes, missing assets, skipped manifest entries, or server-only links before running deployment_execute_static_publish or deployment_trigger_export, or diagnosing why a static publish was refused.
Don't use when: Producing persistent static files on disk — use deployment_trigger_export instead; checking the status of an export already triggered — use deployment_get_export_status instead.
Arguments: Takes no arguments (omit input or pass an empty object {}).
Returns: {ok, counts: {routesSucceeded, routesFailed, assetsSucceeded, assetsFailed}, failedRoutes: [{path, kind, reason}], failedAssets: [{url, reason}], skippedManifestEntries: [{reason, detail}], unreferencedThemeFiles, droppedReferences: [{page, url, attribute, reason ("not-exported" | "needs-server")}] (a sample of up to 200), droppedReferenceCount? (the total, including entries outside the sample), basePath?, basePathRewriteWarning?, consentWarning?, warnings?: [{code, message, paths?}] (never blocks; tell the owner)}. ok is true only when zero routes and zero assets failed.
Side effects: None persistent; briefly reserves the process-local export slot, writes to a temporary directory, deletes the temporary directory on completion, and restores the prior export snapshot. Never modifies the site, export output directory, credentials, or remote hosts.
Fails when: Caller lacks system.read (ToolPermissionDeniedError), another export is already running in this process (code ALREADY_RUNNING), unexpected input keys are passed (ToolInputError), or the export engine or temporary storage fails.
Keywords: diagnose static export, check broken export links, preflight static publish. Example requests: "Check if anything would break when exporting my site as static files." "Why was our static site publish refused?"`,
    sideEffects: "none",
    authorization: { permission: "system.read" },
    inputSchema: NO_INPUT_SCHEMA,
    inputExample: {},
  },
  {
    name: "deployment_get_export_status",
    purpose: "Check the status, counts, and failure details of the current or most recent static export.",
    description: `Reports the process-local status snapshot of the currently running or most recent static-site export started by deployment_trigger_export.
Use when: Polling after deployment_trigger_export to see whether the export finished, failed, or had route/asset failures, or checking whether an export is currently running before starting a new one.
Don't use when: Starting a new static export — use deployment_trigger_export instead; running a fresh read-only diagnostic check without writing persistent files — use deployment_diagnose_static_export instead.
Arguments: Takes no arguments (omit input or pass an empty object {}).
Returns: ExportRunSnapshot with {status ("idle" | "running" | "completed" | "errored"), startedAtIso, finishedAtIso, outputDir}; when status is "completed", also includes {ok, counts: {routesSucceeded, routesFailed, assetsSucceeded, assetsFailed}, failedRoutes, failedAssets, skippedManifestEntries, unreferencedThemeFiles, droppedReferences (a sample of up to 200), droppedReferenceCount? (the total), basePath?, basePathRewriteWarning?, consentWarning?, warnings?: [{code, message, paths?}] (never blocks; tell the owner)} (ok is true only when every route and asset exported successfully); when status is "errored", includes {error}.
Side effects: None; reads in-memory process-local state with no disk or network I/O.
Fails when: Caller lacks system.read (ToolPermissionDeniedError) or unexpected input keys are passed (ToolInputError).
Keywords: export status, static build progress, check export result. Example requests: "Is the static site export finished yet?" "Did any pages or images fail in the last static export?"`,
    sideEffects: "none",
    authorization: { permission: "system.read" },
    inputSchema: NO_INPUT_SCHEMA,
    inputExample: {},
  },
  {
    name: "deployment_get_dockerfile",
    purpose: "Read the repo-root Dockerfile contents and its current etag for version-safe editing.",
    description: `Reads the repo-root Dockerfile's current contents (or reports that none exists yet) together with a content-derived etag required for version-checked writes.
Use when: Inspecting the project's Dockerfile or obtaining a fresh etag immediately before calling deployment_set_dockerfile.
Don't use when: Saving changes to the Dockerfile — use deployment_set_dockerfile instead; exporting static HTML files — use deployment_trigger_export instead.
Arguments: Takes no arguments (omit input or pass an empty object {}).
Returns: {exists: true, contents: "<file text>", etag: '"<sha256>"'} when a repo-root Dockerfile exists, or {exists: false, contents: null, etag: 'W/"missing"'} when none exists yet. Pass etag as ifMatch to deployment_set_dockerfile.
Side effects: None; read-only filesystem check and read of the fixed repo-root Dockerfile path. Does not validate, build, or deploy any container image.
Fails when: Caller lacks system.read (ToolPermissionDeniedError) or unexpected input keys are passed (ToolInputError).
Keywords: read dockerfile, view docker config, get dockerfile etag. Example requests: "Show me what is currently in our Dockerfile." "Check if this site has a Dockerfile set up."`,
    sideEffects: "none",
    authorization: { permission: "system.read" },
    inputSchema: NO_INPUT_SCHEMA,
    inputExample: {},
  },
  {
    name: "deployment_set_dockerfile",
    purpose: "Replace the repo-root Dockerfile contents after verifying the current etag.",
    description: `Overwrites the repo-root Dockerfile (or creates it if absent) with full replacement contents only when ifMatch matches the file's current etag on disk.
Use when: Updating or creating the repo-root Dockerfile after reading its current contents and etag with deployment_get_dockerfile.
Don't use when: Reading the current Dockerfile or getting a fresh etag — use deployment_get_dockerfile first; running a static HTML export — use deployment_trigger_export instead.
Arguments: contents (required non-empty string — full replacement file text; previous contents are not backed up and Dockerfile syntax is not validated) and ifMatch (required non-empty string — the etag returned by deployment_get_dockerfile or a prior deployment_set_dockerfile call). Path is fixed to the repo-root Dockerfile and cannot be changed.
Returns: The updated DockerfileSourceSnapshot {exists: true, contents, etag} reflecting the newly written file and its new sha256 etag.
Side effects: Overwrites or creates the repo-root Dockerfile on disk. Does not validate Dockerfile syntax, back up prior contents, run docker build, restart services, or deploy anything.
Fails when: Caller lacks system.write (ToolPermissionDeniedError), contents or ifMatch are missing/empty or input is not an object (ToolInputError), or the file on disk changed since ifMatch was read (ToolInputError whose message includes the current etag and current file contents so you can reconcile and retry).
Keywords: edit dockerfile, update docker config, save dockerfile. Example requests: "Update our Dockerfile to use Node 22." "Create a Dockerfile for deploying this site."`,
    sideEffects: "mutates-durable-state",
    authorization: { permission: "system.write" },
    inputSchema: SET_DOCKERFILE_SCHEMA,
    inputExample: { contents: "FROM scratch\n", ifMatch: '"example-etag"' },
    usageNotes: "Use the current etag from deployment_get_dockerfile and the complete Dockerfile contents you intend to save.",
  },
];
