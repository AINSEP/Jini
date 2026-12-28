import type { RequestListener } from "node:http";
import path from "node:path";
import { rm } from "node:fs/promises";
import { resolveConfiguredOrigin, type OriginRegistryPort } from "@jini-ai/core/contracts/server/verified-origin";
import type { SiteCookieConsentDeps } from "@jini-ai/core/contracts/headless/site-cookie-consent";
import type { ObservabilityPort } from "@jini-ai/core/contracts/observability";
import { formatIncidentCopy, recordFailureCopy, runTracedOperation, tryRecordFailureReference, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import { orFallback } from "@jini-ai/core/errors/idioms";
import type { SecurityHeaderSet } from "@jini-ai/core/contracts/server/security-headers";
import { exportSite as runExport } from "../entry.js";
import type { ExportReport as BaseExportReport, ExportSiteArgs, ExportWarning, RouteManifest } from "../contracts.js";
import { createNodeAppFactory, createNodeArtifactWriter, createNodeAssetSource } from "../node-adapters.js";
import { createExportPreflight, type ExportPreflightCopy } from "./export-preflight.js";
import { withSecurityMeta } from "./static-security-headers.js";
import { rewriteExportMediaResponse, type ExportMediaUrlDeps } from "./media-original-urls.js";
import { exportPublicOrigin, rewriteExportOriginResponse } from "./public-origin-policy.js";

export function selectDeclaredThemeScripts({ themes, activeThemeId }: { themes: readonly { manifest: { id: string; scripts?: readonly { src: string }[] } }[]; activeThemeId: string | undefined }, _optional: Record<string, never> = {}): string[] {
  const theme = themes.find(item => item.manifest.id === activeThemeId);
  return (theme?.manifest.scripts ?? []).map(script => script.src).filter(src => src.startsWith('/') && !src.startsWith('//'));
}

export interface ExportSiteRouteDeps {
  readonly workspaceId: string;
  readonly clock: { nowIso(): string };
  readonly originRegistry: OriginRegistryPort;
  readonly cookieConsent?: SiteCookieConsentDeps;
  readonly createSiteApp: (optional?: { themeId?: string }) => RequestListener;
  readonly observability: ObservabilityPort;
  readonly reporter?: Pick<ErrorReporter, "record">;
  readonly fetch: typeof globalThis.fetch;
  readonly trackFetch: (required: { fetch: typeof globalThis.fetch; observability: ObservabilityPort }) => typeof globalThis.fetch;
  readonly preflightCopy: ExportPreflightCopy;
  readonly buildPreviewExportManifest: (required: { routeDeps: ExportSiteRouteDeps & { resolveActiveThemeId?: () => Promise<string> } }, optional: Pick<ExportSiteOptions, "includeThemePreviews">) => Promise<{ manifest: RouteManifest; themeCount: number }>;
  readonly bindExportMediaUrls: (required: { deps: ExportSiteRouteDeps }) => ExportMediaUrlDeps<{ status: string; kind?: string; source: { sha256: string } }>;
  readonly themeLayout: ExportSiteArgs["themeLayout"];
  readonly assetUrlPrefixes: ExportSiteArgs["assetUrlPrefixes"];
  readonly declaredThemeAssets: (required: { routeDeps: ExportSiteRouteDeps; activeThemeId: string | undefined }) => string[];
  readonly requestHeaders: ExportSiteArgs["requestHeaders"];
  readonly exportHtml: (required: { html: string; publicOrigin?: string; stripNativeFormTools: ExportSiteRouteDeps["withoutNativeFormTools"] }) => string;
  readonly withoutNativeFormTools: (required: { html: string }, optional?: Record<string, never>) => string;
  readonly publicPageSecurityHeaders: (required: Record<string, never>) => SecurityHeaderSet;
  readonly extractListingMoreHrefs: (required: { html: string }) => readonly string[];
  readonly extractListingPageHrefs: (required: { html: string }) => readonly string[];
  readonly listingJsonNextPath: (required: { path: string; body: string }) => string | undefined;
  readonly themePreviewExportSize: (required: { report: BaseExportReport; themeCount: number }) => { themeCount: number; htmlSizeMultiplier: number; sizeMultiplier: number; additionalPages: number };
  readonly reportInfo: (message: string) => void;
  /**
   * The host's post-export checks, such as naming routes that will not work on a static host.
   * `message` is host-cataloged copy. Warnings never block; a throw here is recorded and ignored.
   */
  readonly exportWarnings?: (required: ExportWarningsInput) => readonly ExportWarning[] | Promise<readonly ExportWarning[]>;
}

/** What a host can inspect to decide its warnings: the finished export and the manifest it came from. */
export interface ExportWarningsInput {
  readonly report: BaseExportReport;
  readonly manifest: RouteManifest;
}

export interface ExportSiteOptions {
  /** The same composition-root object `createApp`/`host src/server/runtime/composition/deps.ts` already build — the exporter
   *  boots the real app with this, exactly like `cli/commands/serve.ts` does. */
  routeDeps: ExportSiteRouteDeps;
  outputDir: string;
  /** By default, replace this export's files and keep unrelated files (removing files this process
   *  did not write is destructive — see `cli/commands/export.ts` for the `--clean` flag).
   *  Pass `true` to remove the directory's existing contents before writing. */
  clean?: boolean;
  /**
   * When set (e.g. `"/my-repo"` for a host that serves the site under a repository subpath), every root-relative reference this
   * exporter writes — HTML `href`/`src`/`srcset`/`poster`, `sitemap.xml`'s `<loc>`, `robots.txt`'s `Sitemap:` line, a
   * redirect stub's target — is rewritten to carry this prefix. Omitted/empty (the default) leaves
   * every byte this exporter writes IDENTICAL to a pre-`--base-path` export — proven by
   * `site-exporter.test.ts`'s own "unset is inert" regression test, not just asserted in this
   * comment.
   */
  basePath?: string;
  /** Destination URL supplied by this export request or deploy target; never saved as site identity. */
  publicUrl?: string;
  /** Request-local theme override for a selected static capture; never activates it. */
  themeId?: string;
  /** Portable static copies render one theme; deployment builds retain previews. */
  includeThemePreviews?: boolean;
}


/** Site-relative listing hrefs as discovered export routes of `kind`; protocol-relative/absolute ones are dropped. */
/** The given options with each one also accepting an explicit `undefined` (destructured values). */
type MaybeOptions<T> = { [K in keyof T]?: T[K] | undefined };

function listingRoutes({ hrefs, kind }: { hrefs: readonly string[]; kind: string }, _optional: Record<string, never> = {}) {
  return hrefs.filter((href) => href.startsWith("/") && !href.startsWith("//")).map((href) => ({ path: href, kind, label: href }));
}

/** Keep precedence visible to result consumers and the CLI through the existing warning field:
 * a public URL owns the output prefix, so an explicit base path beside it is reported as ignored. */
function ignoredBasePathNotice({ publicUrl, basePath, warning }: MaybeOptions<Pick<ExportSiteOptions, "publicUrl" | "basePath">> & { warning: string | undefined }) {
  if (publicUrl === undefined || basePath === undefined) return {};
  return { basePathRewriteWarning: ["The base path was ignored because the public URL sets the path.", warning].filter(Boolean).join(" ") };
}

/** Validate the destination through Jini's origin owner; scope every rewrite to this copy.
 * No registration or mutation of the live site's origin. A destination overrides its old public URL.
 * @complexity One bounded registry read plus O(URL bytes); invalid destinations throw before export.
 */
async function resolveExportIdentity({ routeDeps, publicUrl }: Pick<ExportSiteOptions, "routeDeps"> & MaybeOptions<Pick<ExportSiteOptions, "publicUrl">>, _options = {}) {
  // The configured-origin owner refuses non-HTTPS, loopback, userinfo, query and fragment URLs.
  const destination = publicUrl === undefined ? undefined : resolveConfiguredOrigin({ env: { destination: publicUrl }, envVarName: "destination", clock: routeDeps.clock, warn: () => {} });
  if (publicUrl !== undefined && !destination) throw new Error("The public URL must be a public HTTPS address.");
  // A publish renders against its own destination, without changing the local site's trust root.
  const publicOrigin = destination && `https://${destination.host}${destination.port === undefined ? "" : `:${destination.port}`}`;
  const publicBaseUrl = publicOrigin && publicOrigin + (destination.basePath ?? "");
  const sourceOrigin = await exportPublicOrigin({ registry: routeDeps.originRegistry, workspaceId: routeDeps.workspaceId });
  return { publicOrigin, publicBaseUrl, sourceOrigin };
}

/** Compose the real CMS manifest/theme/security policy with Jini's export engine. */
export async function exportHostSite(required: ExportSiteOptions, _options = {}): Promise<ReturnType<typeof finishExportReport>> {
  // Packaging and manifest failures may happen without any outbound requests to observe.
  return runTracedOperation({ observability: required.routeDeps.observability, name: "site.export", work: () => packageHostSite(required) });
}

async function packageHostSite({ routeDeps, outputDir, clean, basePath, includeThemePreviews, themeId, publicUrl }: ExportSiteOptions): Promise<ReturnType<typeof finishExportReport>> {
  const tracedFetch = routeDeps.trackFetch({ fetch: (input, init) => routeDeps.fetch(input, init), observability: routeDeps.observability });
  const { manifest, themeCount } = await exportManifestForTheme({ routeDeps }, { themeId, includeThemePreviews });
  const { publicOrigin, publicBaseUrl, sourceOrigin } = await resolveExportIdentity({ routeDeps, publicUrl });
  // The resolved destination owns its prefix: custom domains and user Pages sites can be at root.
  const outputBasePath = publicBaseUrl ? new URL(publicBaseUrl).pathname : basePath;
  const writer = createNodeArtifactWriter({}, {});
  // Sitemaps require absolute loc values; RSS requires an absolute channel link. With no public
  // identity omit both, including stale copies in a reused output directory (the CLI default).
  const omitted = publicOrigin ? [] : ["/sitemap.xml", "/feed.xml"];
  const siteApp = themeId === undefined ? routeDeps.createSiteApp() : routeDeps.createSiteApp({ themeId });
  const consentWarning = await routeDeps.cookieConsent?.exportWarning?.();
  // Pre-flight warnings (A421 placeholder, A400 third-party scripts) ride the same report field as the consent warning.
  const preflight = createExportPreflight({ ownOrigins: [publicBaseUrl, sourceOrigin], copy: routeDeps.preflightCopy });
  const report = await runExport({
    outputDir: path.resolve(outputDir),
    manifest: { build: async () => ({ ...manifest, routes: manifest.routes.filter(route => !omitted.includes(route.path)) }) },
    app: createNodeAppFactory({ createApp: () => siteApp }, {}),
    writer: { ...writer, prepare: async (required, optional) => {
      await writer.prepare(required, optional);
      for (const file of omitted) await rm(path.join(required.outputDir, file.slice(1)), { force: true });
    } },
    fetch: exportFetch({ routeDeps, tracedFetch, publicBaseUrl, sourceOrigin }),
    assetSource: createNodeAssetSource({}, {}),
    themeLayout: routeDeps.themeLayout,
    assetUrlPrefixes: routeDeps.assetUrlPrefixes,
    assetUrls: async () => {
      const consentAssets = await routeDeps.cookieConsent?.exportAssets?.() ?? [];
      preflight.setConsentConfigured({ configured: consentAssets.length > 0 });
      return [...routeDeps.declaredThemeAssets({ routeDeps, activeThemeId: manifest.activeTheme?.id }), ...consentAssets];
    },
    requestHeaders: routeDeps.requestHeaders,
    security: { transformHtml: ({ html }) => {
      preflight.observePage({ html });
      const exported = routeDeps.exportHtml({ html, stripNativeFormTools: routeDeps.withoutNativeFormTools, ...(publicBaseUrl === undefined ? {} : { publicOrigin: publicBaseUrl }) });
      return withSecurityMeta({ html: exported, headers: routeDeps.publicPageSecurityHeaders({}) });
    } },
    errorPage: { outputFile: "404.html", acceptStatus: ({ status }) => status >= 400 && status < 500,
      rejectionReason: ({ status }) => `expected a 4xx response for the 404 probe, got ${status}` },
    assetPathFailureReason: "asset URL resolved outside the output directory — refused",
    describeError: ({ error }) => describeExportError({ routeDeps, error }),
    discoverRoutes: ({ path, html }) => discoverExportRoutes({ routeDeps, path, html }),
  }, { ...(clean !== undefined ? { clean } : {}), ...(outputBasePath !== undefined ? { basePath: outputBasePath } : {}) });
  const warnings = await hostWarnings({ routeDeps, report, manifest });
  return finishExportReport({ report: warnings.length === 0 ? report : { ...report, warnings: [...(report.warnings ?? []), ...warnings] }, outputDir, publicOrigin, publicUrl, basePath, themeCount, consentWarning: preflight.joinWarnings({ existing: consentWarning }), themePreviewExportSize: routeDeps.themePreviewExportSize, reportInfo: routeDeps.reportInfo });
}

/** A warning check must never cost the owner a finished export, so its failure is only recorded. */
async function hostWarnings({ routeDeps, report, manifest }: { routeDeps: ExportSiteRouteDeps } & ExportWarningsInput): Promise<readonly ExportWarning[]> {
  try {
    return await routeDeps.exportWarnings?.({ report, manifest }) ?? [];
  } catch (error) {
    routeDeps.reportInfo(recordFailureCopy({ error, operation: "site.export", step: "Check export warnings", message: "[export] Could not check the export for warnings." }, { reporter: routeDeps.reporter }));
    return [];
  }
}

// Export reports can leave the host. Keep the cause in the incident record, not in the report.
function describeExportError({ routeDeps, error }: { routeDeps: ExportSiteRouteDeps; error: unknown }): string {
  if (!routeDeps.reporter) {
    // The host telemetry sink is best-effort and must not change the export response.
    void orFallback({ work: () => routeDeps.observability.reportError({ error, context: { operation: "site.export" } }),
      fallback: undefined, step: "Report static export error" });
  }
  const reference = tryRecordFailureReference({ error, step: "Read or write export resource", operation: "site.export" }, { reporter: routeDeps.reporter });
  return formatIncidentCopy({ message: "Could not read or write an export resource. Check the site and the output directory, then try the export again.", reference });
}

function exportFetch({ routeDeps, tracedFetch, publicBaseUrl, sourceOrigin }: {
  routeDeps: ExportSiteRouteDeps; tracedFetch: typeof globalThis.fetch; publicBaseUrl: string | undefined; sourceOrigin: string | undefined;
}): ExportSiteArgs["fetch"] {
  return async ({ url }, options) => rewriteExportMediaResponse({
    response: await rewriteExportOriginResponse({ response: await tracedFetch(url, options?.init), url, publicOrigin: publicBaseUrl, sourceOrigin }),
    deps: routeDeps.bindExportMediaUrls({ deps: routeDeps }),
  });
}

// See-more batches (`<page>/_more/<key>/<after>`): each exported page's next-batch link is
// exported too, and that batch's own link after it, so the button works on a static host.
// A JSON batch's next batch comes from its `nextCursor`; a page or HTML batch names it in its button.
// Numbered listing pages (`<page>/page/<n>`, Bug C): each page's prev/next links are followed
// the same way, so every page is written as `.../page/<n>/index.html`.
function discoverExportRoutes({ routeDeps, path, html }: { routeDeps: ExportSiteRouteDeps; path: string; html: string }): ReturnType<typeof listingRoutes> {
  const more = routeDeps.extractListingMoreHrefs({ html });
  const jsonNext = routeDeps.listingJsonNextPath({ path, body: html });
  return [
    ...listingRoutes({ hrefs: [...more, ...(jsonNext === undefined ? [] : [jsonNext])], kind: "listing-batch" }),
    ...listingRoutes({ hrefs: routeDeps.extractListingPageHrefs({ html }), kind: "listing-page" }),
  ];
}

/** The site's manifest for its active theme, or for one chosen theme rendered as if active (then without previews). */
function exportManifestForTheme(
  { routeDeps }: Pick<ExportSiteOptions, "routeDeps">,
  { themeId, includeThemePreviews }: MaybeOptions<Pick<ExportSiteOptions, "themeId" | "includeThemePreviews">> = {},
) {
  return routeDeps.buildPreviewExportManifest({ routeDeps: themeId === undefined ? routeDeps : { ...routeDeps, resolveActiveThemeId: async () => themeId } }, themeId !== undefined ? { includeThemePreviews: false } : includeThemePreviews === undefined ? {} : { includeThemePreviews });
}

/** Return publication diagnostics after the exporter has closed its fresh app session. */
function finishExportReport({ report, outputDir, publicOrigin, publicUrl, basePath, themeCount, consentWarning, themePreviewExportSize, reportInfo }: {
  report: BaseExportReport; outputDir: string; publicOrigin: string | undefined; publicUrl: string | undefined;
  basePath: string | undefined; themeCount: number; consentWarning: string | undefined;
  themePreviewExportSize: ExportSiteRouteDeps["themePreviewExportSize"]; reportInfo: ExportSiteRouteDeps["reportInfo"];
}) {
  // Jini's reference scan diagnoses retained broken links; it does not remove them. A dropped
  // reference must be backed by an actual removal. Download-only removals are recorded by static-copy.
  const result = { ...report, ...(consentWarning ? { consentWarning } : {}), outputDir, droppedReferences: [], droppedReferenceCount: 0, ...(publicOrigin ? { publicOrigin } : {}),
    ...ignoredBasePathNotice({ publicUrl, basePath, warning: report.basePathRewriteWarning }) };
  if (themeCount === 1) return result;
  const themePreview = themePreviewExportSize({ report, themeCount });
  reportInfo(`[export] Theme previews: ${themeCount} themes, ${themePreview.additionalPages} additional pages, ${themePreview.sizeMultiplier.toFixed(2)}x export bytes (${themePreview.htmlSizeMultiplier.toFixed(2)}x HTML); shared assets are deduplicated.`);
  return { ...result, themePreview };
}


