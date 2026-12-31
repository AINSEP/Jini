import { expect, it, vi } from "vitest";
import { createSiteBackupToolMetadata } from "@jini-ai/core/tool-metadata/site-backup";
import { bindSiteBackupTools, type SiteBackupToolDeps } from "../backup/site/tool-registrations.js";
import { runInAssistantHost } from "./assistant-host-approval.js";

it.each([[true, 1], [false, 0]])("site_share_revoke with no execution delegate, host asks: %s, shows %i card and never parks", async (hostAsks, count) => {
  const revoke = vi.fn(async () => ({}));
  const deps = { workspaceId: "workspace", authorize: async () => ({ allowed: true, reason: "test" }),
    siteShareBackend: { create: vi.fn(), list: vi.fn(), revoke } } as unknown as SiteBackupToolDeps;
  const bound = bindSiteBackupTools({ importDescription: "Import", commitDescription: "Commit", shareDescription: "Share",
    catalogModule: "site-backup", toolMetadata: createSiteBackupToolMetadata({ archiveLabel: "site archive" }), modelFacingErrors: [],
    resolveDeps: ({ deps }: { deps: SiteBackupToolDeps }) => deps, planSiteBackup: vi.fn(), pushSiteBackup: vi.fn(),
    parseStaticExportInput: vi.fn(), parseSiteImportInput: vi.fn(), parseSiteImportListQuery: vi.fn() });
  const registration = bound.buildSiteBackupRegistrations({ deps, surfaces: {} as never }).find(row => row.descriptor.id === "site_share_revoke")!;
  const outcome = await runInAssistantHost({ registration, input: { shareId: "share" }, hostAsks });
  expect(outcome).toMatchObject({ parked: false, status: "completed" });
  expect(outcome.cards).toHaveLength(count);
  expect(revoke).toHaveBeenCalledOnce();
});
