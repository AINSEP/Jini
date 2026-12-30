import { buildDomainRegistrations, indexCatalogById, requireInputRecord, requireString, adaptLegacyAuthorize, requireToolPermission, type AgentToolDefinition, type AgentToolSideEffect, type ToolHandler, type ToolRegistration, type ToolExecutionContext, type ToolContributor } from "@jini-ai/core";
import { forbiddenRule, withModelFacingErrors, type ModelFacingErrorRule } from "@jini-ai/core/model-facing-tool-errors";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import type { AuthorizeFn } from "@jini-ai/core/contracts/events";
import type { SiteImportBackend } from "./import-backend.js";
import type { SiteShareBackend } from "./share-backend.js";
import type { parseSiteImportInput } from "./import-backend.js";
import type { StaticExportInput } from "./static-export-selection.js";
import { SiteShareRefusal } from "./share-refusal.js";
import { PLAN_TOOL_ID, PUSH_PERMISSION, SITE_BACKUP_DOMAIN as DOMAIN, SITE_BACKUP_PUSH_TOOL_ID } from "./backup-service.js";

export interface SiteBackupToolDeps {
  readonly authorize: AuthorizeFn; readonly workspaceId: string;
  readonly siteImportBackend?: Pick<SiteImportBackend, "importBackup" | "listPage">; readonly siteShareBackend?: Pick<SiteShareBackend, "create" | "list" | "revoke">;
}

const MUTATES_DURABLE_STATE = "mutates-durable-state";

/** The host binds its own `StaticExportSelectionPolicy` into the injected parser, so the wiring layer never owns path policy or refusal text. */
type ParseStaticExportInput = (required: { input: unknown }) => StaticExportInput;

/**
 * @file The site-backup domain's agent tools: Git backup (`site_backup_plan`/`site_backup_push`, whose
 * logic and safety rules live in `backup-service.ts`, shared with the admin Git backup route), site
 * shares (`site_share_*`) and imports (`site_import_*`). This module is the catalog, the risk map and
 * the thin handlers.
 */

const INCLUDE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  description: "Which parts of the site to back up. Every switch defaults to true; set one to false to leave it out.",
  properties: {
    database: { type: "boolean", description: "The site database: content, menus, media records and settings. No accounts, members, form submissions, sessions or saved credentials. Credential-looking content is retained with warnings." },
    media: { type: "boolean", description: "Uploaded media files (not chat attachments)." },
    themes: { type: "boolean", description: "Installed themes." },
    plugins: { type: "boolean", description: "Installed agent plugins and skills (never plugin OAuth data)." },
    settings: { type: "boolean", description: "The site's config.json and .site-meta.json." },
  },
} as const;

const PLAN_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["owner", "repo"],
  properties: {
    credential: {
      type: "string",
      description: "Label of the saved custom credential or host connection to push with. Optional when exactly one saved custom credential points at a host's apiOrigin (source_control_get_capabilities lists each host's apiOrigin), or when none does and the host has a saved connection.",
    },
    owner: { type: "string", description: "Owner or organization (the account) of the target repository on the host." },
    repo: { type: "string", description: "Target repository name. It must be PRIVATE and already have at least one commit." },
    branch: { type: "string", description: "Branch to commit to. Optional; defaults to the repository's default branch. Must already exist." },
    folder: {
      type: "string",
      description: "Repository-relative folder the backup is written to; it is REPLACED as a whole by each backup. Optional; defaults to the site's folder name.",
    },
    include: INCLUDE_SCHEMA,
    commitMessage: { type: "string" },
  },
} as const;

const PUSH_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["planId"],
  properties: {
    planId: { type: "string", description: "The planId site_backup_plan returned. Single-use; valid for 10 minutes." },
    acknowledgeCredentialWarnings: { type: "boolean", description: "Set true only after the human reviews and confirms every credential warning in the plan. Allows backing up the original bytes to the private repository. Omit or set false to refuse warned files." },
  },
} as const;

function siteImportTools(importDescription: string): AgentToolDefinition[] {
  return [
    { name: "site_import_backup",
      purpose: "Stage a site backup for importing from a share link or an uploaded ZIP.",
      description: `Verify a site backup archive from a public HTTPS share URL or authenticated ZIP upload and prepare it for owner setup. ${importDescription}
Use when: Creating a new site from an exported site backup ZIP or public share link.
Don't use when: Listing previous imports — use site_import_list instead; creating a shareable backup archive of this site — use site_share_create instead; backing up this site to a private Git repository — use site_backup_plan and site_backup_push instead.
Arguments: Supply exactly one source: url (public HTTPS share URL) OR uploadId (ID from the authenticated application/zip upload endpoint; never a filesystem path). Optional displayName (1–200 characters) and requestId (1–128 letters, digits, dashes, or underscores; reuse only when retrying the same import).
Returns: A SiteImportView with importId, status, source, instructions and optional setupUrl or adminUrl. A newly staged import has status needs-owner and null newSiteId and newSiteName. A refusal can return { ok: false, code, message }.
Side effects: Downloads the linked archive or consumes the upload, verifies and stages it, and records the import in the caller's private history. The owner completes setup to create and start the site.
Fails when: Caller lacks system.write permission (SITE_BACKUP_FORBIDDEN), local site import is not configured (UNAVAILABLE), input is malformed or passes both/neither url and uploadId (ToolInputError or INVALID_INPUT), the import lane or staging area is full (BUSY), staging lacks space (INSUFFICIENT_STORAGE), the request ID was used for a different source (REQUEST_CONFLICT), the upload is missing, expired, or used (NOT_FOUND or UPLOAD_USED), or the download fails (DOWNLOAD_FAILED, DOWNLOAD_TIMEOUT, or INVALID_CONTENT_TYPE). Archive verification can also refuse the import.
Keywords: import site, restore backup zip, clone share link, "Import a site from this backup link", "Create a new site from the ZIP I uploaded"`,
      sideEffects: MUTATES_DURABLE_STATE, authorization: { permission: "system.write" },
      inputSchema: { type: "object", additionalProperties: false, oneOf: [{ required: ["url"] }, { required: ["uploadId"] }], properties: { url: { type: "string", description: "Public HTTPS share URL." }, uploadId: { type: "string", description: "ID from the authenticated application/zip upload endpoint; never a filesystem path." }, displayName: { type: "string", maxLength: 200 }, requestId: { type: "string", maxLength: 128, description: "Reuse for a retry of the same import. Omit for a separate import." } } },
      inputExample: { uploadId: "example-upload-id" },
      usageNotes: "Use the upload ID returned by the authenticated ZIP upload, or provide a public HTTPS share URL instead.",
    },
    { name: "site_import_list",
      purpose: "List your private site import history with statuses and setup instructions.",
      description: `List the signed-in principal's private site import history, including date, source, created site, status, and opening/setup instructions.
Use when: Checking the status of past or recent site imports or retrieving opening and owner-setup links for an imported site.
Don't use when: Starting a new site import — use site_import_backup instead; listing exports/shares created from this site — use site_share_list instead.
Arguments: cursor (optional string, max 96 characters) is the nextCursor returned by a previous page; omit to read the first page. No other fields are accepted.
Returns: A SiteImportPage of the caller's own imports (scoped to the caller and carrying no credential values) with optional nextCursor, or { ok: false, code, message } on refusal.
Side effects: None; read-only listing of the caller's import history.
Fails when: Caller lacks system.read permission (SITE_BACKUP_FORBIDDEN), local site import is unconfigured (UNAVAILABLE), unexpected input fields are supplied (INVALID_INPUT / ToolInputError), or cursor is malformed (INVALID_CURSOR).
Keywords: import history, past site imports, check import status, "Show my recent site imports", "Find the setup link for the site I just imported"`,
      sideEffects: "none", authorization: { permission: "system.read" }, inputSchema: { type: "object", additionalProperties: false, properties: { cursor: { type: "string", maxLength: 96, description: "nextCursor from the previous page." } } }, inputExample: {},
    },
  ];
}

function siteGitBackupTools(commitDescription: string): AgentToolDefinition[] {
  return [
    { name: PLAN_TOOL_ID,
      purpose: "Plan a read-only backup of this site into a folder of a private Git repository.",
      description: `Plan a backup of this site (database content and settings without accounts, members, form submissions, sessions, or saved credentials; media; themes; installed plugins/skills; settings) into one folder of a private Git repository on a plugin-provided git host.
Use when: Preparing to back up this site to a private Git repository and reviewing the exact files, sizes, skipped oversized files, and credentialWarnings before calling site_backup_push.
Don't use when: Pushing an already-planned backup — use site_backup_push instead; publishing a rendered site to a repository — use source_control_execute_commit instead; exporting a downloadable ZIP archive or static HTML copy — use site_share_create or site_export_static instead.
Arguments: owner and repo (required strings) name an existing PRIVATE repository with at least one commit; credential (optional label; omit when unambiguous; call source_control_get_capabilities for each host's apiOrigin; if no connection exists yet, ask which repository first, then call credential_copy_from_project first and only open credential_save with kind source-control if unavailable); branch (optional existing branch, defaults to repository default); folder (optional repo-relative folder replaced as a whole, defaults to site folder name); include (optional booleans database, media, themes, plugins, settings, all default true); commitMessage (optional string).
Returns: { planned: true, planId, expiresAt, credential, repository, visibility, branch, folder, folderExists, include, fileCount, totalBytes, totalSize, files: [{ path, bytes }], skipped, credentialWarnings, notes, nextStep } — show the plan to the user and pass planId to site_backup_push — or { planned: false, code, message } naming what to fix. Limits: at most 3000 files and 1 GiB (oversized media/theme/plugin files go to skipped; oversized database fails).
Side effects: Reads the repository, may create a temporary database snapshot file that it removes, and stores a temporary in-memory plan. It leaves the repository untouched.
Fails when: Caller lacks site-backup.push or custom-credentials.write permission (SITE_BACKUP_FORBIDDEN), input validation fails (SITE_BACKUP_INVALID_INPUT / ToolInputError), or planning refuses with CREDENTIAL_NOT_FOUND, CREDENTIAL_AMBIGUOUS, CREDENTIAL_UNREADABLE, REPOSITORY_NOT_FOUND, REPOSITORY_NOT_PRIVATE, NO_PUSH_PERMISSION, REPOSITORY_EMPTY, BRANCH_NOT_FOUND, FOLDER_IS_FILE, DATABASE_SNAPSHOT_FAILED, UNSUPPORTED_DATA, UNSUPPORTED_SCHEMA, LIMIT_EXCEEDED, PROVIDER_ERROR, NETWORK_UNREACHABLE, or UNAVAILABLE.
Keywords: plan git backup, backup site to a private repository, Git repo backup preview, "Back up my site to my private Git repo", "Check what files will be included in a Git backup"`,
      sideEffects: "none",
      authorization: { permission: PUSH_PERMISSION },
      inputSchema: { ...PLAN_SCHEMA, properties: { ...PLAN_SCHEMA.properties, commitMessage: { ...PLAN_SCHEMA.properties.commitMessage, description: commitDescription } } },
      inputExample: { owner: "example-owner", repo: "example-site-backup" },
      usageNotes: "Replace the example owner and repository with the private destination the user selected.",
    },
    { name: SITE_BACKUP_PUSH_TOOL_ID,
      purpose: "Push a single-use site backup plan to a private Git repository in one commit.",
      description: `Push the single-use backup plan produced by site_backup_plan to the private Git repository in one non-force commit, replacing only the planned backup folder.
Use when: Executing a freshly planned Git backup after showing the user the site_backup_plan summary, or polling an in-progress upload with the same planId.
Don't use when: Creating or re-planning a backup after PLAN_STALE, DIVERGED_BRANCH, or plan expiry — use site_backup_plan instead; exporting a downloadable backup or static HTML ZIP — use site_share_create or site_export_static instead.
Arguments: planId (required single-use ID from site_backup_plan, valid for 10 minutes and bound to the same principal); acknowledgeCredentialWarnings (optional boolean; pass acknowledgeCredentialWarnings: true only after the human reviews and explicitly confirms every path and kind in credentialWarnings to preserve original bytes in the private repo).
Returns: On completion: { pushed: true, commitSha, commitUrl, repository, branch, folder, filesWritten, totalBytes }. While a large upload is still running: { pushed: false, cancelled: false, inProgress: true, planId, progress: { filesDone, filesTotal, bytesDone, bytesTotal }, message } — report progress and call site_backup_push again with the same planId to keep waiting (never starts a second upload). On refusal or abort: { pushed: false, cancelled: false, code, message } or { pushed: false, cancelled: false, reason: "abandoned" }.
Side effects: Uploads blobs/trees and writes one non-force Git commit replacing the target folder in the private repository (older versions stay in Git history). Consumes the single-use planId.
Fails when: Caller lacks site-backup.push or custom-credentials.write permission (SITE_BACKUP_FORBIDDEN), input is invalid (SITE_BACKUP_INVALID_INPUT / ToolInputError), warnings are unacknowledged (UNSAFE_FILE), or push refuses with PLAN_NOT_FOUND, PLAN_EXPIRED, PLAN_STALE, DIVERGED_BRANCH, CREDENTIAL_NOT_FOUND, CREDENTIAL_AMBIGUOUS, CREDENTIAL_UNREADABLE, REPOSITORY_NOT_FOUND, REPOSITORY_NOT_PRIVATE, NO_PUSH_PERMISSION, PROVIDER_ERROR, NETWORK_UNREACHABLE (already retried with backoff; do not retry in a loop), or UNAVAILABLE.
Keywords: push git backup, commit site backup, finish repository backup, "Go ahead and push the site backup to my repository", "Check if my Git backup upload has finished"`,
      sideEffects: MUTATES_DURABLE_STATE,
      authorization: { permission: PUSH_PERMISSION },
      inputSchema: PUSH_SCHEMA,
      inputExample: { planId: "example-plan-id" },
      usageNotes: "Use the fresh planId from site_backup_plan. Review any credential warnings with the user first.",
    },
  ];
}

function siteShareTools(shareDescription: string): AgentToolDefinition[] {
  return [
    { name: "site_share_create",
      purpose: "Create a downloadable site backup ZIP share or poll an in-progress export job.",
      description: `Create a downloadable backup ZIP export/share of this site, or poll an in-progress create job using its jobId. ${shareDescription}
Use when: Generating a shareable or downloadable backup ZIP of this site's content, media, themes, and settings, or checking progress on a running share export.
Don't use when: Exporting rendered static HTML pages to open locally in a browser — use site_export_static instead; backing up to a private Git repository — use site_backup_plan and site_backup_push instead; listing or revoking existing shares — use site_share_list or site_share_revoke instead.
Arguments: jobId (optional 36-character lowercase hex/hyphen UUID) only when polling an in-progress create call; omit to start a new export. No other fields are accepted.
Returns: On completion: a SiteShareView ({ shareId, site, status, downloadUrl, credentialWarnings, needsAcknowledgement, url (which may be null), and optional notes or message }). While still running: { jobId, phase ("preparing" | "archive-or-upload"), progress: { filesDone, filesTotal, bytesDone, bytesTotal } } — poll again with the same jobId. On refusal: { ok: false, code, message }.
Side effects: Archives the site into a private ZIP, uploads it to configured share storage if set, and registers a new entry in the site's private export registry.
Fails when: Caller lacks site-backup.push permission (SITE_BACKUP_FORBIDDEN), share backend is unconfigured (UNAVAILABLE), input has extra fields or a malformed jobId (INVALID_INPUT / ToolInputError), another export is running (BUSY), a polled jobId is unknown or belongs to another principal (JOB_NOT_FOUND), the export includes saved keys (INVALID_INPUT), remote delivery is configured and there are credential warnings (UNSAFE_FILE), or the job is cancelled (CANCELLED).
Keywords: export site zip, create site share, download site backup, "Create a downloadable backup ZIP of my site", "Generate a share link to copy this site"`,
      sideEffects: MUTATES_DURABLE_STATE,
      authorization: { permission: PUSH_PERMISSION },
      inputSchema: { type: "object", additionalProperties: false, properties: { jobId: { type: "string", description: "Only when polling: the jobId returned by this same create operation." } } },
      inputExample: {},
    },
    { name: "site_export_static",
      purpose: "Export this site as an offline static HTML/CSS/JS ZIP for selected themes.",
      description: `Export this site as rendered static HTML, CSS, JavaScript, and referenced public media in one private downloadable ZIP across one or more installed themes.
Use when: Creating an offline-browsable static copy of this site (open index.html from disk with no server required) or polling a running static export job.
Don't use when: Creating a full re-importable site database backup ZIP — use site_share_create instead; backing up to a private Git repository — use site_backup_plan and site_backup_push instead; listing or deleting existing exports — use site_share_list or site_share_revoke instead.
Arguments: Start only: themeIds (optional non-empty array of unique installed theme IDs in selection order; defaults to the active theme) and publicUrl (optional public HTTPS URL for absolute sitemap, feed, and SEO links; omit if unknown). Poll only: jobId alone (never combine jobId with themeIds). Private Library documents are excluded; partial renders include successful pages and note gaps in README.txt.
Returns: On completion: SiteShareView fields including { shareId, file, downloadUrl, offlineCompatibility: [{ theme, findings }], message }. While running: { jobId, phase, progress } — poll with only that jobId. On refusal: { ok: false, code, message }.
Side effects: Captures rendered pages for the selected themes, builds a private static ZIP (with index.html, README.txt, sites/<theme>/, and media/), and registers it in the site's private export registry. Does not publish publicly or export the database.
Fails when: Caller lacks site-backup.push permission (SITE_BACKUP_FORBIDDEN), static exporter or share storage is unavailable (UNAVAILABLE), input or selected themeIds are invalid (INVALID_INPUT / ToolInputError), another export is already running (BUSY), the polled jobId is unknown, expired, or belongs to another principal (JOB_NOT_FOUND), or export is cancelled (CANCELLED).
Keywords: static html export, offline site zip, download rendered website, "Export my site as static HTML files I can open offline", "Download a static ZIP of my active theme"`,
      sideEffects: MUTATES_DURABLE_STATE,
      authorization: { permission: PUSH_PERMISSION },
      inputSchema: { type: "object", additionalProperties: false, properties: { publicUrl: { type: "string", description: "Optional public HTTPS destination for absolute sitemap, feed and SEO URLs. Omit when unknown; start only." }, jobId: { type: "string", description: "Only when polling this static export; never combine with themeIds." }, themeIds: { type: "array", minItems: 1, uniqueItems: true, items: { type: "string" }, description: "Ordered installed theme IDs. Start only; defaults to the active theme." } } },
      inputExample: {},
    },
    { name: "site_share_list",
      purpose: "List this site's private backup and static export registry entries.",
      description: `List this site's private export registry, including active, failed, expired, and revoked backup and static exports, without revealing storage credentials or tokens.
Use when: Viewing existing site exports/shares, retrieving a downloadUrl or share link, or finding a shareId before calling site_share_revoke.
Don't use when: Creating a new backup share or static export — use site_share_create or site_export_static instead; revoking an export — use site_share_revoke instead; listing site imports — use site_import_list instead.
Arguments: Takes no arguments (pass an empty object {}).
Returns: { shares: [SiteShareView] } where each entry includes shareId, site, creation/revocation dates, bytes, sha256, status, link (if any), downloadUrl, credentialWarnings, and needsAcknowledgement, or { ok: false, code, message } on refusal. Pass shareId to site_share_revoke to revoke an export.
Side effects: None; read-only listing of this site's export registry. Does not create exports or reveal storage credentials.
Fails when: Caller lacks site-backup.push permission (SITE_BACKUP_FORBIDDEN), share storage is unconfigured (UNAVAILABLE), or any unexpected input field is passed (INVALID_INPUT / ToolInputError).
Keywords: list site exports, view backup shares, find download link, "Show all backup exports I created for this site", "Find the share ID for my last site export"`,
      sideEffects: "none",
      authorization: { permission: PUSH_PERMISSION },
      inputSchema: { type: "object", additionalProperties: false, properties: {} },
      inputExample: {},
    },
    { name: "site_share_revoke",
      purpose: "Revoke a site export by shareId, disabling its link and deleting its ZIP.",
      description: `Revoke one of this site's exports by shareId, disabling its public link before local or remote cleanup.
Use when: Taking down a previously created site backup share or static export so its link and stored ZIP are no longer accessible.
Don't use when: Finding which exports exist — use site_share_list instead; creating a new export — use site_share_create or site_export_static instead.
Arguments: shareId (required non-empty string) from site_share_list. No other fields are accepted. Retrying the same shareId retries any failed cleanup or remote purge.
Returns: The updated SiteShareView with status revoked, or { ok: false, code, message } on refusal or cleanup failure. Revoked entries remain listed in site_share_list; already downloaded copies cannot be recalled.
Side effects: Disables the share's public token and marks the entry revoked, then deletes the local ZIP and attempts remote cleanup when applicable.
Fails when: Caller lacks site-backup.push permission (SITE_BACKUP_FORBIDDEN), share backend is unconfigured (UNAVAILABLE), input has extra fields or missing shareId (INVALID_INPUT / ToolInputError), no matching share exists for this site (NOT_FOUND), or local or remote deletion fails (DELETE_FAILED).
Keywords: revoke share link, delete site export, remove backup zip, "Revoke the public backup link for my site", "Delete that exported site ZIP"`,
      sideEffects: MUTATES_DURABLE_STATE,
      authorization: { permission: PUSH_PERMISSION },
      inputSchema: { type: "object", additionalProperties: false, required: ["shareId"], properties: { shareId: { type: "string" } } },
      inputExample: { shareId: "example-share-id" },
      usageNotes: "Use the shareId from site_share_list for the export the user wants to revoke.",
    },
  ];
}

export function createSiteBackupCatalog(required: { importDescription: string; commitDescription: string; shareDescription: string }, _optional = {}): AgentToolDefinition[] {
  return [
    ...siteImportTools(required.importDescription),
    ...siteGitBackupTools(required.commitDescription),
    ...siteShareTools(required.shareDescription),
  ];
}

/** This wiring layer's own risk classification, cross-checked against the catalog's `sideEffects`. */
export const siteBackupDerivedRisk: ReadonlyMap<string, AgentToolSideEffect> = new Map<string, AgentToolSideEffect>([
  ["site_import_backup", MUTATES_DURABLE_STATE],
  ["site_import_list", "none"],
  // -> a non-decrypting credential list, one decrypting resolve, four read-only host GETs, a
  // database snapshot held in memory (its restore-point file deleted at once), a disk walk, and an
  // in-memory plan. Nothing durable is written anywhere.
  [PLAN_TOOL_ID, "none"],
  // -> blobs, trees, a commit and a non-force ref update in a
  // THIRD-PARTY repository — the same classification custom_credential_write_files carries.
  [SITE_BACKUP_PUSH_TOOL_ID, MUTATES_DURABLE_STATE],
  ["site_share_create", MUTATES_DURABLE_STATE],
  ["site_export_static", MUTATES_DURABLE_STATE],
  ["site_share_list", "none"],
  ["site_share_revoke", MUTATES_DURABLE_STATE],
]);

/**
 * What reaches the model with its real reason instead of a redacted `INTERNAL_ERROR`. Input
 * validation (`CustomCredentialValidationError`) names a field and a rule, never a secret.
 * `CustomCredentialSecretStoreUnconfiguredError` is deliberately absent: it is caught and turned into
 * `CREDENTIAL_UNREADABLE` in `backup-service.ts`, and its own text must never be published.
 * `ToolInputError` specifically is the marker the daemon's `ToolExecutor` reads to classify a
 * rejection as the caller's to fix instead of redacting it into a message-stripped 500.
 */
export function createSiteBackupModelFacingErrors(required: {
  forbiddenError: ModelFacingErrorRule["error"];
  validationError: ModelFacingErrorRule["error"];
}, _optional: Record<string, never> = {}): readonly ModelFacingErrorRule[] {
  return [
    forbiddenRule({ domainPrefix: "SITE_BACKUP", error: required.forbiddenError }),
    { error: required.validationError, code: "SITE_BACKUP_INVALID_INPUT" },
  ];
}

/** One share tool's effect once authorized: its exact input contract, then the backend call. */
type ShareAction = (required: { backend: NonNullable<SiteBackupToolDeps["siteShareBackend"]>; raw: Record<string, unknown>; ctx: ToolExecutionContext; parseStaticExportInput: ParseStaticExportInput }) => Promise<unknown>;

const SHARE_ACTIONS: Record<"create" | "static" | "list" | "revoke", ShareAction> = {
  static: async ({ backend, raw, ctx, parseStaticExportInput }) => backend.create({ principalId: ctx.principal.id, signal: ctx.signal, format: "static", ...parseStaticExportInput({ input: raw }) }),
  list: async ({ backend, raw }) => {
    if (Object.keys(raw).length) throw new SiteShareRefusal({ code: "INVALID_INPUT", message: "site_share_list takes no fields." });
    return { shares: await backend.list({}) };
  },
  revoke: async ({ backend, raw }) => {
    if (Object.keys(raw).some(key => key !== "shareId")) throw new SiteShareRefusal({ code: "INVALID_INPUT", message: "Only shareId is accepted." });
    return await backend.revoke({ shareId: requireString({ input: raw, key: "shareId" }) });
  },
  create: async ({ backend, raw, ctx }) => {
    if (Object.keys(raw).some(key => key !== "jobId") || raw.jobId !== undefined && (typeof raw.jobId !== "string" || !/^[0-9a-f-]{36}$/.test(raw.jobId))) throw new SiteShareRefusal({ code: "INVALID_INPUT", message: "Only an optional share jobId is accepted." });
    return await backend.create({ principalId: ctx.principal.id, signal: ctx.signal, ...(typeof raw.jobId === "string" ? { jobId: raw.jobId } : {}) });
  },
};

/** Authorization stays on the existing backup contributor; backend effects are shared with HTTP. */
async function handleShare(required: { deps: SiteBackupToolDeps; ctx: ToolExecutionContext; action: "create" | "static" | "list" | "revoke"; parseStaticExportInput: ParseStaticExportInput }, _optional: Record<string, never> = {}): Promise<unknown> {
  const { deps, ctx, action, parseStaticExportInput } = required;
  const raw = requireInputRecord({ input: ctx.input });
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: PUSH_PERMISSION }, { entityType: DOMAIN });
  if (!deps.siteShareBackend) return { ok: false, code: "UNAVAILABLE", message: "Site sharing requires a site folder and private storage." };
  try {
    return await SHARE_ACTIONS[action]({ backend: deps.siteShareBackend, raw, ctx, parseStaticExportInput });
  } catch (error) {
    if (error instanceof SiteShareRefusal) return { ok: false, code: error.code, message: error.message };
    throw error;
  }
}

/**
 * Builds this domain's `ToolRegistration[]`.
 *
 * @complexity O(1) at registration.
 */
export function bindSiteBackupTools<THost, TRequest extends SiteBackupToolDeps>(required: {
  importDescription: string; commitDescription: string; shareDescription: string;
  catalogModule: string;
  toolMetadata: NonNullable<Parameters<typeof buildDomainRegistrations>[0]["metadata"]>;
  modelFacingErrors: readonly ModelFacingErrorRule[];
  parseStaticExportInput: ParseStaticExportInput;
  parseSiteImportInput: typeof parseSiteImportInput;
  parseSiteImportListQuery: (required: { query: Record<string, unknown> }) => { ok: true; value: { cursor?: string } } | { ok: false; error: { message: string } };
  resolveDeps: (required: { deps: THost; ctx: ToolExecutionContext }, optional: Record<string, never>) => TRequest;
  planSiteBackup: (required: { deps: TRequest; call: ToolExecutionContext }, optional: Record<string, never>) => Promise<unknown>;
  pushSiteBackup: (required: { deps: TRequest; call: ToolExecutionContext }, optional: Record<string, never>) => Promise<unknown>;
}, _optional: Record<string, never> = {}) {
  const siteBackupAgentToolCatalog = createSiteBackupCatalog(required);
  const catalog = indexCatalogById({ catalog: siteBackupAgentToolCatalog });
  const buildSiteBackupRegistrations = ({ deps: mountedDeps, surfaces: _surfaces }: { deps: THost; surfaces: AssistantSurfaceDeps }, _optional: Record<string, never> = {}): ToolRegistration[] => {
    const handlers: Record<string, ToolHandler> = {
      site_import_backup: ctx => handleImport({ deps: required.resolveDeps({ deps: mountedDeps, ctx }, {}), ctx, list: false, parseSiteImportInput: required.parseSiteImportInput, parseSiteImportListQuery: required.parseSiteImportListQuery }),
      site_import_list: ctx => handleImport({ deps: required.resolveDeps({ deps: mountedDeps, ctx }, {}), ctx, list: true, parseSiteImportInput: required.parseSiteImportInput, parseSiteImportListQuery: required.parseSiteImportListQuery }),
      [PLAN_TOOL_ID]: ctx => required.planSiteBackup({ deps: required.resolveDeps({ deps: mountedDeps, ctx }, {}), call: ctx }, {}),
      [SITE_BACKUP_PUSH_TOOL_ID]: ctx => required.pushSiteBackup({ deps: required.resolveDeps({ deps: mountedDeps, ctx }, {}), call: ctx }, {}),
      site_share_create: ctx => handleShare({ deps: required.resolveDeps({ deps: mountedDeps, ctx }, {}), ctx, action: "create", parseStaticExportInput: required.parseStaticExportInput }),
      site_export_static: ctx => handleShare({ deps: required.resolveDeps({ deps: mountedDeps, ctx }, {}), ctx, action: "static", parseStaticExportInput: required.parseStaticExportInput }),
      site_share_list: ctx => handleShare({ deps: required.resolveDeps({ deps: mountedDeps, ctx }, {}), ctx, action: "list", parseStaticExportInput: required.parseStaticExportInput }),
      site_share_revoke: ctx => handleShare({ deps: required.resolveDeps({ deps: mountedDeps, ctx }, {}), ctx, action: "revoke", parseStaticExportInput: required.parseStaticExportInput }),
    };
    return buildDomainRegistrations({ metadata: required.toolMetadata, domain: DOMAIN, catalogModule: required.catalogModule, catalog,
      handlers: withModelFacingErrors({ handlers, rules: required.modelFacingErrors }), derivedRisk: siteBackupDerivedRisk }).map(registration => {
      const { descriptor } = registration;
      return descriptor.id === 'site_share_revoke' ? { ...registration, descriptor: { ...descriptor, requiresConfirmation: true, confirmationNeedsDelegate: true } } : registration;
    });
  };
  return {
    siteBackupAgentToolCatalog, buildSiteBackupRegistrations,
    contributeSiteBackupTools: (_required: Record<string, never>, _optional: Record<string, never> = {}): ToolContributor<THost, AssistantSurfaceDeps> => ({
      domain: DOMAIN, build: (deps, surfaces) => buildSiteBackupRegistrations({ deps, surfaces }, {}), risk: siteBackupDerivedRisk,
    }),
  };
}

/** Local creation permissions precede all download, upload consumption and registry effects. */
async function handleImport(required: { deps: SiteBackupToolDeps; ctx: ToolExecutionContext; list: boolean; parseSiteImportInput: typeof parseSiteImportInput; parseSiteImportListQuery: (required: { query: Record<string, unknown> }) => { ok: true; value: { cursor?: string } } | { ok: false; error: { message: string } } }, _options: Record<string, never> = {}): Promise<unknown> {
  const { deps, ctx, list, parseSiteImportInput, parseSiteImportListQuery } = required;
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: list ? "system.read" : "system.write" }, { entityType: "site-registry" });
  if (!deps.siteImportBackend) return { ok: false, code: "UNAVAILABLE", message: "Import requires local site creation and a configured sites home." };
  try {
    const input = requireInputRecord({ input: ctx.input });
    if (list) {
      if (Object.keys(input).some(key => key !== "cursor")) throw new SiteShareRefusal({ code: "INVALID_INPUT", message: "site_import_list accepts only cursor." });
      const parsed = parseSiteImportListQuery({ query: input });
      if (!parsed.ok) throw new SiteShareRefusal({ code: "INVALID_CURSOR", message: parsed.error.message });
      return await deps.siteImportBackend.listPage({ ...parsed.value, principalId: ctx.principal.id });
    }
    return await deps.siteImportBackend.importBackup({ ...parseSiteImportInput({ input }), principalId: ctx.principal.id }, { signal: ctx.signal });
  } catch (error) {
    if (error instanceof SiteShareRefusal) return { ok: false, code: error.code, message: error.message };
    throw error;
  }
}
