import { expect, test, vi } from "vitest";
import { exportHostSite, selectDeclaredThemeScripts, type ExportSiteRouteDeps } from "../site-exporter.js";
import type { ExportSiteArgs } from "../../contracts.js";
import { createNoopObservabilityPort } from "@jini-ai/core/contracts/observability";

const runner = vi.hoisted(() => ({ run: vi.fn(async (_args: ExportSiteArgs, _options: unknown) => ({
  routes: { succeeded: [], failed: [] }, assets: { succeeded: [], failed: [] },
  skippedManifestEntries: [], unreferencedThemeFiles: [], droppedReferences: [],
})) }));
vi.mock("../../entry.js", () => ({ exportSite: runner.run }));

// The runner contract accepts an array or a deferred function since restore job-17; the site
// exporter must pass the deferred form (declarations are read after the app opens), so these
// tests fail loudly on the array form instead of silently accepting it.
async function deferredAssetUrls(args: ExportSiteArgs): Promise<readonly string[]> {
  if (typeof args.assetUrls !== "function") throw new Error("Expected the site exporter to pass asset URLs as a deferred function.");
  return args.assetUrls();
}

test("only the active theme's single-slash root-relative scripts are selected", () => {
  const themes = [{ manifest: { id: "active", scripts: [
    { src: "/theme-assets/active.js" }, { src: "//external.example/script.js" },
    { src: "https://external.example/script.js" }, { src: "relative.js" },
  ] } }, { manifest: { id: "inactive", scripts: [{ src: "/theme-assets/inactive.js" }] } }];
  expect(selectDeclaredThemeScripts({ themes, activeThemeId: "active" })).toEqual(["/theme-assets/active.js"]);
  expect(selectDeclaredThemeScripts({ themes, activeThemeId: "inactive" })).toEqual(["/theme-assets/inactive.js"]);
  expect(selectDeclaredThemeScripts({ themes, activeThemeId: undefined })).toEqual([]);
});

function fixture() {
  const buildPreviewExportManifest = vi.fn(async (_required: Parameters<ExportSiteRouteDeps["buildPreviewExportManifest"]>[0], _optional: Parameters<ExportSiteRouteDeps["buildPreviewExportManifest"]>[1]) => ({ manifest: { routes: [], skipped: [], activeTheme: { id: "active" } }, themeCount: 1 }));
  const routeDeps = { workspaceId: "site", clock: { nowIso: () => "now" },
    originRegistry: { canonicalOrigin: async () => { throw new Error("none"); } },
    fetch: globalThis.fetch,
    trackFetch: ({ fetch }: { fetch: typeof globalThis.fetch }) => fetch,
    createSiteApp: vi.fn(() => () => {}), buildPreviewExportManifest,
    cookieConsent: { exportAssets: async () => ["/_consent/runtime.js"] },
    preflightCopy: { contactEmailPlaceholder: "CONTACT", placeholderWarning: () => undefined, thirdPartyWarning: () => undefined },
    declaredThemeAssets: ({ activeThemeId }: { activeThemeId: string | undefined }) => selectDeclaredThemeScripts({
      themes: [{ manifest: { id: "active", scripts: [{ src: "/theme-assets/active.js" }] } }], activeThemeId,
    }),
  } as unknown as ExportSiteRouteDeps;
  return { routeDeps, buildPreviewExportManifest };
}

test("a packaging fault ends one export operation and preserves the original rejection", async () => {
  const { routeDeps } = fixture();
  const cause = new Error("private packaging detail");
  const end = vi.fn();
  const trackOperation = vi.fn(() => ({ run: <T>(work: () => T): T => work(), end }));
  runner.run.mockRejectedValueOnce(cause);
  const observability = { ...createNoopObservabilityPort({}), trackOperation };

  await expect(exportHostSite({ routeDeps: { ...routeDeps, observability }, outputDir: "/unused-export" })).rejects.toBe(cause);
  expect(trackOperation).toHaveBeenCalledExactlyOnceWith({ name: "site.export" });
  expect(end).toHaveBeenCalledExactlyOnceWith({ outcome: "failed", failed: true });
});

test("consent assets join declared scripts, the destination URL owns the prefix, and export uses host fetch", async () => {
  const { routeDeps } = fixture();
  const bytes = Buffer.from("fixture");
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(bytes, { headers: { "content-type": "application/octet-stream" } }));
  const globalFetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected global fetch"));
  try {
    await exportHostSite({ routeDeps: { ...routeDeps, fetch,
      bindExportMediaUrls: () => ({ workspaceId: routeDeps.workspaceId, originRegistry: routeDeps.originRegistry,
        findMedia: vi.fn(), resolveContentTypes: vi.fn(), mediaPublicPath: vi.fn() }),
    }, outputDir: "/unused-export", publicUrl: "https://destination.example/copy", basePath: "/ignored" });
    const [args, options] = runner.run.mock.calls.at(-1)!;
    expect(options).toEqual({ basePath: "/copy" });
    expect(typeof args.assetUrls === "function" ? await args.assetUrls() : args.assetUrls).toEqual(["/theme-assets/active.js", "/_consent/runtime.js"]);
    const url = "http://localhost:1234/assets/fixture.bin";
    const init = { headers: { "x-export-fixture": "binding" } };
    const response = await args.fetch({ url }, { init });
    expect(fetch.mock.calls).toEqual([[url, init]]);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
    expect(globalFetch).not.toHaveBeenCalled();
  } finally { globalFetch.mockRestore(); }
});

test("an explicit theme suppresses previews and is passed only to the fresh app", async () => {
  const { routeDeps, buildPreviewExportManifest } = fixture();
  await exportHostSite({ routeDeps, outputDir: "/unused-export", themeId: "selected", includeThemePreviews: true });
  expect(buildPreviewExportManifest.mock.calls.at(-1)?.[1]).toEqual({ includeThemePreviews: false });
  expect(routeDeps.createSiteApp).toHaveBeenCalledWith({ themeId: "selected" });
});

test("an explicit theme is resolved by the manifest builder and the fresh app serves that theme", async () => {
  const { routeDeps, buildPreviewExportManifest } = fixture();
  const resolved: string[] = [];
  buildPreviewExportManifest.mockImplementation(async ({ routeDeps: manifestDeps }) => {
    const id = await manifestDeps.resolveActiveThemeId!();
    resolved.push(id);
    return { manifest: { routes: [], skipped: [], activeTheme: { id } }, themeCount: 1 };
  });
  const createSiteApp = vi.fn<ExportSiteRouteDeps["createSiteApp"]>(options => (_request, response) => {
    response.writeHead(200, { "content-type": "text/plain" });
    response.end(`theme:${options?.themeId}`);
  });
  await exportHostSite({ routeDeps: { ...routeDeps, createSiteApp }, outputDir: "/unused-export", themeId: "selected" });
  expect(resolved).toEqual(["selected"]);
  expect(createSiteApp.mock.calls).toEqual([[{ themeId: "selected" }]]);
  const [args] = runner.run.mock.calls.at(-1)!;
  const session = await args.app.open({});
  try {
    const response = await globalThis.fetch(session.baseUrl, { signal: AbortSignal.timeout(2000) });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("theme:selected");
    expect(createSiteApp.mock.calls).toEqual([[{ themeId: "selected" }]]);
  } finally { await session.close({}); }
});

test.each([
  ["https://destination.example:8443", "https://destination.example:8443", "/"],
  ["https://destination.example:8443/copy", "https://destination.example:8443", "/copy"],
])("destination %s preserves its port and owns the output prefix", async (publicUrl, publicOrigin, basePath) => {
  const { routeDeps } = fixture();
  const exportHtml = vi.fn<ExportSiteRouteDeps["exportHtml"]>(({ html }) => html);
  const withoutNativeFormTools: ExportSiteRouteDeps["withoutNativeFormTools"] = ({ html }) => html;
  const result = await exportHostSite({ routeDeps: { ...routeDeps, exportHtml, withoutNativeFormTools, publicPageSecurityHeaders: () => ({}) },
    outputDir: "/unused-export", publicUrl,
  });
  const [args, options] = runner.run.mock.calls.at(-1)!;
  args.security.transformHtml({ html: "<html><head></head><body>copy</body></html>" });
  expect(result.publicOrigin).toBe(publicOrigin);
  expect(options).toEqual({ basePath });
  expect(exportHtml.mock.calls).toEqual([[{ html: "<html><head></head><body>copy</body></html>",
    publicOrigin: publicUrl, stripNativeFormTools: withoutNativeFormTools,
  }]]);
});

test.each([false, true])("clean=%s and missing consent assets preserve the explicit export options", async clean => {
  const { routeDeps } = fixture();
  const { cookieConsent: _consent, ...withoutConsent } = routeDeps;
  await exportHostSite({ routeDeps: withoutConsent, outputDir: "/unused-export", clean });
  const [args, options] = runner.run.mock.calls.at(-1)!;
  expect(options).toEqual({ clean });
  expect(await deferredAssetUrls(args)).toEqual(["/theme-assets/active.js"]);
});

test("a consent provider without an exportAssets hook still exports the declared theme assets", async () => {
  const { routeDeps } = fixture();
  const { exportAssets: _assets, ...cookieConsent } = routeDeps.cookieConsent!;
  await exportHostSite({ routeDeps: { ...routeDeps, cookieConsent }, outputDir: "/unused-export" });
  const [args] = runner.run.mock.calls.at(-1)!;
  expect(await deferredAssetUrls(args)).toEqual(["/theme-assets/active.js"]);
});

test("404 policy accepts only 4xx statuses and describes rejected probes and thrown values exactly", async () => {
  const { routeDeps } = fixture();
  await exportHostSite({ routeDeps, outputDir: "/unused-export" });
  const [args] = runner.run.mock.calls.at(-1)!;
  expect(args.errorPage.outputFile).toBe("404.html");
  expect([399, 400, 404, 499, 500].map(status => args.errorPage.acceptStatus({ status }))).toEqual([false, true, true, true, false]);
  expect(args.errorPage.rejectionReason!({ status: 503 })).toBe("expected a 4xx response for the 404 probe, got 503");
  const message = "Could not read or write an export resource. Check the site and the output directory, then try the export again.";
  expect(args.describeError({ error: new Error("private renderer detail") })).toBe(message);
  expect(args.describeError({ error: "private network detail" })).toBe(message);
  expect(args.describeError({ error: null })).toBe(message);
});

test("export failure copy links to the recorded cause without returning private detail", async () => {
  const { routeDeps } = fixture();
  const error = new Error("private renderer detail", { cause: new Error("private file path") });
  const record = vi.fn(() => ({ errorId: "ERR-0123-4567-89AB-CDEF" }));
  const deps = { ...routeDeps, reporter: { record } };
  await exportHostSite({ routeDeps: deps, outputDir: "/unused-export" });
  const [args] = runner.run.mock.calls.at(-1)!;

  expect(args.describeError({ error })).toBe("Could not read or write an export resource. Check the site and the output directory, then try the export again. (error ERR-0123-4567-89AB-CDEF)");
  expect(record).toHaveBeenCalledExactlyOnceWith({ error, step: "Read or write export resource", operation: "site.export" });
});

test("an export without a reporter still passes the failure cause to host observability", async () => {
  const { routeDeps } = fixture();
  const error = new Error("private output path");
  const reportError = vi.fn().mockRejectedValue(new Error("observability offline"));
  const observability = { ...createNoopObservabilityPort({}), reportError };
  await exportHostSite({ routeDeps: { ...routeDeps, observability }, outputDir: "/unused-export" });
  const [args] = runner.run.mock.calls.at(-1)!;

  expect(args.describeError({ error })).toBe("Could not read or write an export resource. Check the site and the output directory, then try the export again.");
  expect(reportError).toHaveBeenCalledExactlyOnceWith({ error, context: { operation: "site.export" } });
});
