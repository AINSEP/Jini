import { parseSiteImportInput } from "../import-backend.js";
import { SiteShareRefusal } from "../share-refusal.js";
import { expect, it, vi } from "vitest";
import { indexCatalogById, ToolInputError } from "@jini-ai/core";
import { reclassifyToolError } from "@jini-ai/core/model-facing-tool-errors";
import type { ToolExecutionContext } from "@jini-ai/core";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { bindSiteBackupTools, createSiteBackupCatalog, createSiteBackupModelFacingErrors, siteBackupDerivedRisk, type SiteBackupToolDeps } from "../tool-registrations.js";
import { expectAuthoredCommands } from "../../../__tests__/command-conformance.js";

it("publishes authored examples for every backup and share command without registry quarantines", () => {
  const outsideRegistration = () => { throw new Error("registration must not run any backup operation"); };
  const bound = bindSiteBackupTools({ importDescription: "Import", commitDescription: "Commit", shareDescription: "Share",
    catalogModule: "site-backup", toolMetadata: {}, modelFacingErrors: [], resolveDeps: outsideRegistration,
    parseSiteImportInput: outsideRegistration, parseStaticExportInput: outsideRegistration,
    parseSiteImportListQuery: outsideRegistration, planSiteBackup: outsideRegistration, pushSiteBackup: outsideRegistration });
  expectAuthoredCommands(bound.buildSiteBackupRegistrations({ deps: {}, surfaces: {} as AssistantSurfaceDeps }));
});

it("classifies injected caller-safe errors while leaving secret-store failures for redaction", () => {
  class PermissionRefusal extends Error {}
  class ValidationRefusal extends Error {}
  class SecretStoreFailure extends Error {}
  const rules = createSiteBackupModelFacingErrors({ forbiddenError: PermissionRefusal, validationError: ValidationRefusal }, {});
  for (const [err, message] of [
    [new PermissionRefusal("Permission denied"), "SITE_BACKUP_FORBIDDEN: Permission denied"],
    [new ValidationRefusal("Choose a repository"), "SITE_BACKUP_INVALID_INPUT: Choose a repository"],
  ] as const) {
    const converted = reclassifyToolError({ err, rules });
    expect(converted).toBeInstanceOf(ToolInputError);
    expect(converted).toMatchObject({ message });
  }
  const secret = new SecretStoreFailure("private decrypted detail");
  const unexpected = new Error("private driver detail");
  for (const err of [secret, unexpected]) expect(reclassifyToolError({ err, rules })).toBe(err);
});

it("preserves the eight catalog IDs, required fields and independent risk map with injected descriptions", () => {
  const catalog = createSiteBackupCatalog({ importDescription: "Import site", commitDescription: "Commit copy", shareDescription: "Share archive" });
  expect(catalog.map(tool => tool.name)).toEqual(["site_import_backup", "site_import_list", "site_backup_plan", "site_backup_push", "site_share_create", "site_export_static", "site_share_list", "site_share_revoke"]);
  for (const tool of catalog) expect(tool.sideEffects).toBe(siteBackupDerivedRisk.get(tool.name));
  const byId = indexCatalogById({ catalog });
  expect(byId.get("site_import_backup")).toMatchObject({ description: `Verify a site backup archive from a public HTTPS share URL or authenticated ZIP upload and prepare it for owner setup. Import site
Use when: Creating a new site from an exported site backup ZIP or public share link.
Don't use when: Listing previous imports — use site_import_list instead; creating a shareable backup archive of this site — use site_share_create instead; backing up this site to a private Git repository — use site_backup_plan and site_backup_push instead.
Arguments: Supply exactly one source: url (public HTTPS share URL) OR uploadId (ID from the authenticated application/zip upload endpoint; never a filesystem path). Optional displayName (1–200 characters) and requestId (1–128 letters, digits, dashes, or underscores; reuse only when retrying the same import).
Returns: A SiteImportView with importId, status, source, instructions and optional setupUrl or adminUrl. A newly staged import has status needs-owner and null newSiteId and newSiteName. A refusal can return { ok: false, code, message }.
Side effects: Downloads the linked archive or consumes the upload, verifies and stages it, and records the import in the caller's private history. The owner completes setup to create and start the site.
Fails when: Caller lacks system.write permission (SITE_BACKUP_FORBIDDEN), local site import is not configured (UNAVAILABLE), input is malformed or passes both/neither url and uploadId (ToolInputError or INVALID_INPUT), the import lane or staging area is full (BUSY), staging lacks space (INSUFFICIENT_STORAGE), the request ID was used for a different source (REQUEST_CONFLICT), the upload is missing, expired, or used (NOT_FOUND or UPLOAD_USED), or the download fails (DOWNLOAD_FAILED, DOWNLOAD_TIMEOUT, or INVALID_CONTENT_TYPE). Archive verification can also refuse the import.
Keywords: import site, restore backup zip, clone share link, "Import a site from this backup link", "Create a new site from the ZIP I uploaded"`, inputSchema: { oneOf: [{ required: ["url"] }, { required: ["uploadId"] }] } });
  expect(byId.get("site_backup_plan")).toMatchObject({ inputSchema: { required: ["owner", "repo"], properties: { commitMessage: { description: "Commit copy" } } } });
  expect(byId.get("site_backup_push")).toMatchObject({ inputSchema: { required: ["planId"] } });
  expect(byId.get("site_share_revoke")).toMatchObject({ inputSchema: { required: ["shareId"] } });
  expect(byId.get("site_share_create")?.description).toBe(`Create a downloadable backup ZIP export/share of this site, or poll an in-progress create job using its jobId. Share archive
Use when: Generating a shareable or downloadable backup ZIP of this site's content, media, themes, and settings, or checking progress on a running share export.
Don't use when: Exporting rendered static HTML pages to open locally in a browser — use site_export_static instead; backing up to a private Git repository — use site_backup_plan and site_backup_push instead; listing or revoking existing shares — use site_share_list or site_share_revoke instead.
Arguments: jobId (optional 36-character lowercase hex/hyphen UUID) only when polling an in-progress create call; omit to start a new export. No other fields are accepted.
Returns: On completion: a SiteShareView ({ shareId, site, status, downloadUrl, credentialWarnings, needsAcknowledgement, url (which may be null), and optional notes or message }). While still running: { jobId, phase ("preparing" | "archive-or-upload"), progress: { filesDone, filesTotal, bytesDone, bytesTotal } } — poll again with the same jobId. On refusal: { ok: false, code, message }.
Side effects: Archives the site into a private ZIP, uploads it to configured share storage if set, and registers a new entry in the site's private export registry.
Fails when: Caller lacks site-backup.push permission (SITE_BACKUP_FORBIDDEN), share backend is unconfigured (UNAVAILABLE), input has extra fields or a malformed jobId (INVALID_INPUT / ToolInputError), another export is running (BUSY), a polled jobId is unknown or belongs to another principal (JOB_NOT_FOUND), the export includes saved keys (INVALID_INPUT), remote delivery is configured and there are credential warnings (UNSAFE_FILE), or the job is cancelled (CANCELLED).
Keywords: export site zip, create site share, download site backup, "Create a downloadable backup ZIP of my site", "Generate a share link to copy this site"`);
});

it("offers optional credential-warning acknowledgement only on private backup pushes", () => {
  const catalog = indexCatalogById({ catalog: createSiteBackupCatalog({ importDescription: "Import", commitDescription: "Commit", shareDescription: "Share" }) });
  expect(catalog.get("site_backup_push")).toMatchObject({ inputSchema: {
    type: "object", additionalProperties: false, required: ["planId"], properties: {
      acknowledgeCredentialWarnings: { type: "boolean", description: expect.stringContaining("original bytes") },
    },
  } });
  expect(catalog.get("site_backup_push")?.description).toContain("acknowledgeCredentialWarnings: true");
  expect(catalog.get("site_share_create")?.inputSchema).not.toHaveProperty("properties.acknowledgeCredentialWarnings");
});

it("authorizes import and share handlers before any backend effect", async () => {
  const importBackup = vi.fn(); const listPage = vi.fn(); const create = vi.fn(); const list = vi.fn(); const revoke = vi.fn();
  const deps = { catalogModule: "site-backup", catalog: indexCatalogById({ catalog: createSiteBackupCatalog({ importDescription: "Import site", commitDescription: "Commit copy", shareDescription: "Share archive" }) }),
    toolMetadata: {}, modelFacingErrors: [], authorize: vi.fn(async () => ({ allowed: false, reason: "denied" })), workspaceId: "w",
    siteImportBackend: { importBackup, listPage }, siteShareBackend: { create, list, revoke } } as unknown as SiteBackupToolDeps;
  const bound = bindSiteBackupTools({ importDescription: "Import site", commitDescription: "Commit copy", shareDescription: "Share archive",
    catalogModule: "site-backup", toolMetadata: {}, modelFacingErrors: [], resolveDeps: ({ deps }: { deps: SiteBackupToolDeps }) => deps,
    planSiteBackup: vi.fn(), pushSiteBackup: vi.fn(), parseStaticExportInput: vi.fn(), parseSiteImportInput: vi.fn(), parseSiteImportListQuery: vi.fn() });
  const registrations = bound.buildSiteBackupRegistrations({ deps, surfaces: {} as AssistantSurfaceDeps });
  const ctx = { input: {}, principal: { id: "owner" }, signal: new AbortController().signal } as ToolExecutionContext;
  for (const id of ["site_import_backup", "site_import_list", "site_share_create", "site_export_static", "site_share_list", "site_share_revoke"]) {
    const registration = registrations.find(tool => tool.descriptor.id === id);
    if (!registration) throw new Error(`missing ${id}`);
    await expect(registration.handler(ctx)).rejects.toThrow();
  }
  for (const effect of [importBackup, listPage, create, list, revoke]) expect(effect).not.toHaveBeenCalled();
  expect(deps.authorize).toHaveBeenCalledTimes(6);
});

it("resolves live request deps once per dispatch and push poll (mutation: resolve-deps-at-registration)", async () => {
  const copy = { importDescription: "Import", commitDescription: "Commit", shareDescription: "Share" };
  const mounted = { current: { workspaceId: "first", authorize: vi.fn(async () => ({ allowed: true, reason: "test" })) } };
  const first = mounted.current;
  const resolveDeps = vi.fn(({ deps }: { deps: typeof mounted; ctx: ToolExecutionContext }) => deps.current);
  const planSiteBackup = vi.fn(async (_required: { deps: typeof first; call: ToolExecutionContext }, _optional: Record<string, never>) => ({ planned: true }));
  const pushSiteBackup = vi.fn(async (_required: { deps: typeof first; call: ToolExecutionContext }, _optional: Record<string, never>) => ({ pushed: false as const, cancelled: true as const }));
  const bound = bindSiteBackupTools({ ...copy, catalogModule: "site-backup", toolMetadata: {}, modelFacingErrors: [], resolveDeps,
    parseSiteImportInput: vi.fn(), parseStaticExportInput: vi.fn(), parseSiteImportListQuery: vi.fn(), planSiteBackup, pushSiteBackup });
  const contributor = bound.contributeSiteBackupTools({}, {});
  const registrations = contributor.build(mounted, {} as AssistantSurfaceDeps);
  expect(resolveDeps).not.toHaveBeenCalled(); expect(contributor.risk).toBe(siteBackupDerivedRisk);
  const prior = createSiteBackupCatalog(copy);
  expect(bound.siteBackupAgentToolCatalog).toEqual(prior);
  expect(registrations.map(tool => tool.descriptor.id)).toEqual(prior.map(tool => tool.name));
  const contexts = ["first", "second"].map(id => ({ input: {}, principal: { id }, signal: new AbortController().signal } as ToolExecutionContext));
  for (const id of ["site_backup_plan", "site_backup_push"]) {
    const handler = registrations.find(tool => tool.descriptor.id === id)!.handler;
    mounted.current = first;
    await handler(contexts[0]!);
    const second = { workspaceId: "second", authorize: vi.fn(async () => ({ allowed: false, reason: "denied" })) };
    mounted.current = second;
    await handler(contexts[1]!);
    const operation = id === "site_backup_plan" ? planSiteBackup : pushSiteBackup;
    expect(operation.mock.calls).toEqual([[{ deps: first, call: contexts[0] }, {}], [{ deps: second, call: contexts[1] }, {}]]);
    expect(operation.mock.calls[0]?.[0].deps).toBe(first); expect(operation.mock.calls[1]?.[0].deps).toBe(second);
  }
  expect(resolveDeps).toHaveBeenCalledTimes(4);
  for (const [index, ctx] of [contexts[0], contexts[1], contexts[0], contexts[1]].entries()) {
    expect(resolveDeps.mock.calls[index]?.[0].deps).toBe(mounted); expect(resolveDeps.mock.calls[index]?.[0].ctx).toBe(ctx);
  }
});

it("dispatches import and share with live backends without constructing backup services", async () => {
  const listPage = vi.fn(async () => ({ imports: [] })); const list = vi.fn(async () => []);
  const authorize = vi.fn(async () => ({ allowed: true, reason: "test" }));
  const deps: SiteBackupToolDeps = { workspaceId: "workspace", authorize, siteImportBackend: { importBackup: vi.fn(), listPage }, siteShareBackend: { create: vi.fn(), list, revoke: vi.fn() } };
  const resolveDeps = vi.fn(({ deps }: { deps: SiteBackupToolDeps; ctx: ToolExecutionContext }) => deps);
  const planSiteBackup = vi.fn(); const pushSiteBackup = vi.fn();
  const bound = bindSiteBackupTools({ importDescription: "Import", commitDescription: "Commit", shareDescription: "Share",
    catalogModule: "site-backup", toolMetadata: {}, modelFacingErrors: [], resolveDeps, planSiteBackup, pushSiteBackup,
    parseSiteImportInput: vi.fn(), parseStaticExportInput: vi.fn(), parseSiteImportListQuery: () => ({ ok: true as const, value: {} }) });
  const registrations = bound.buildSiteBackupRegistrations({ deps, surfaces: {} as AssistantSurfaceDeps }, {});
  const ctx = { input: {}, principal: { id: "owner" }, signal: new AbortController().signal } as ToolExecutionContext;
  expect(resolveDeps).not.toHaveBeenCalled();
  expect(await registrations.find(tool => tool.descriptor.id === "site_import_list")!.handler(ctx)).toEqual({ imports: [] });
  expect(await registrations.find(tool => tool.descriptor.id === "site_share_list")!.handler(ctx)).toEqual({ shares: [] });
  Object.assign(deps, { authorize: vi.fn(async () => ({ allowed: false, reason: "denied" })) });
  await expect(registrations.find(tool => tool.descriptor.id === "site_share_list")!.handler(ctx)).rejects.toThrow();
  expect(resolveDeps).toHaveBeenCalledTimes(3); expect(listPage).toHaveBeenCalledOnce(); expect(list).toHaveBeenCalledOnce();
  expect(planSiteBackup).not.toHaveBeenCalled(); expect(pushSiteBackup).not.toHaveBeenCalled();
});

it("dispatches valid create, revoke and import inputs with the caller scope and preserves typed refusals", async () => {
  const importBackup = vi.fn<NonNullable<SiteBackupToolDeps["siteImportBackend"]>["importBackup"]>().mockRejectedValue(
    new SiteShareRefusal({ code: "BUSY", message: "Wait for a staged import" }),
  );
  const create = vi.fn<NonNullable<SiteBackupToolDeps["siteShareBackend"]>["create"]>();
  const revoke = vi.fn<NonNullable<SiteBackupToolDeps["siteShareBackend"]>["revoke"]>();
  const deps: SiteBackupToolDeps = {
    workspaceId: "workspace", authorize: async () => ({ allowed: true, reason: "test" }),
    siteImportBackend: { importBackup, listPage: vi.fn() }, siteShareBackend: { create, list: vi.fn(), revoke },
  };
  const bound = bindSiteBackupTools({ importDescription: "Import", commitDescription: "Commit", shareDescription: "Share",
    catalogModule: "site-backup", toolMetadata: {}, modelFacingErrors: [], resolveDeps: ({ deps }: { deps: SiteBackupToolDeps }) => deps,
    planSiteBackup: vi.fn(), pushSiteBackup: vi.fn(), parseStaticExportInput: vi.fn(), parseSiteImportInput, parseSiteImportListQuery: vi.fn(),
  });
  const registrations = bound.buildSiteBackupRegistrations({ deps, surfaces: {} as AssistantSurfaceDeps });
  const signal = new AbortController().signal;
  const call = (id: string, input: unknown) => registrations.find(tool => tool.descriptor.id === id)!.handler({
    executionId: "exec", run: { id: "run" }, input, principal: { id: "site-owner" }, signal,
  });
  const jobId = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
  expect(await call("site_share_create", { jobId: "invalid" })).toEqual({
    ok: false, code: "INVALID_INPUT", message: "Only an optional share jobId is accepted.",
  });
  expect(await call("site_share_revoke", { shareId: "share", force: true })).toEqual({
    ok: false, code: "INVALID_INPUT", message: "Only shareId is accepted.",
  });
  expect(create).not.toHaveBeenCalled();
  expect(revoke).not.toHaveBeenCalled();

  const fault = new Error("registry fault");
  create.mockRejectedValueOnce(fault);
  await expect(call("site_share_create", { jobId })).rejects.toBe(fault);
  revoke.mockRejectedValueOnce(new SiteShareRefusal({ code: "NOT_FOUND", message: "Share not found for this site." }));
  expect(await call("site_share_revoke", { shareId: "share" })).toEqual({ ok: false, code: "NOT_FOUND", message: "Share not found for this site." });
  expect(await call("site_import_backup", { url: "https://share.example/a.zip", requestId: "request-1" })).toEqual({
    ok: false, code: "BUSY", message: "Wait for a staged import",
  });
  expect(create.mock.calls).toEqual([[{ principalId: "site-owner", signal, jobId }]]);
  expect(revoke.mock.calls).toEqual([[{ shareId: "share" }]]);
  expect(importBackup.mock.calls).toEqual([[{ source: { url: "https://share.example/a.zip" }, requestId: "request-1", principalId: "site-owner" }, { signal }]]);
});

it("names no particular Git host, since the host comes from a plugin", () => {
  const catalog = createSiteBackupCatalog({ importDescription: "Import", commitDescription: "Commit", shareDescription: "Share" });
  expect(catalog.filter((tool) => /github|gitlab|bitbucket/i.test(tool.description)).map((tool) => tool.name)).toEqual([]);
});
