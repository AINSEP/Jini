import { recordFailureCopy, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import { mkdtemp, readdir, readFile, lstat, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ExportReport as BaseExportReport } from "../../static-export/contracts.js";
import { downloadForms, type DownloadHtmlSourceEdits } from "./static-download-html.js";
import type { OwnedTempRootScope } from "./owned-temp-root.js";

/** The exporter report as this packager reads it: the base report plus the public origin a host may record. */
export type ExportReport = BaseExportReport & { publicOrigin?: string | undefined };
/** Host values the static copy cannot own: the parse5 source edits, the file-stem rule and the scratch-folder prefix. */
export interface StaticCopyHost {
  sourceEdits: DownloadHtmlSourceEdits;
  fileStem: (required: { name: string }) => string;
  tempPrefix: string;
  reporter?: Pick<ErrorReporter, "record">;
}

export interface StaticSiteMetadata {
  exportedAt: string;
  theme: string;
  routes: string[];
  failed: { routes: ExportReport["routes"]["failed"]; assets: ExportReport["assets"]["failed"] };
  skipped: { routes: ExportReport["skippedManifestEntries"]; assets: string[]; references: ExportReport["droppedReferences"] };
  /** Generated redirects are delivered, but are not pages/posts in the README count. */
  redirectFiles?: readonly string[] | undefined;
}
export type StaticSiteCopy = { metadata: StaticSiteMetadata; filename: string; siteSlug?: string | undefined; themeId?: string | undefined; publicOrigin?: string | undefined; basePath?: string | undefined; readme?: { name: string; words: string }; files: readonly { path: string; content: Buffer }[] } | { reason: string };
export interface StaticSitePorts {
  render?: (required: { outputDir: string; clean: boolean; themeId?: string | undefined; publicUrl?: string | undefined }) => Promise<ExportReport>;
  context: () => Promise<{ name: string; slug: string; theme: string; themeId?: string | undefined; timeZone?: string | undefined }>;
  now: () => Date;
  /** Installed, valid themes only; copied once at static job start. */
  themes?: () => readonly { themeId: string; title: string }[];
}

/** Static copies are informational only. Import never restores their files or trusts their metadata. */
export function isStaticSitePath({ path: name }: { path: string }, _options = {}): boolean {
  return name === "static_site" || name.startsWith("static_site/");
}

/** One instant in the site's zone, with an explicit ISO offset and a named, human-readable zone. */
function exportStamp({ date, timeZone }: { date: Date; timeZone?: string | undefined }, _options = {}) {
  const zone = timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZoneName: "longOffset" }).formatToParts(date);
  const fields = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const day = `${fields.year}-${fields.month}-${fields.day}`;
  if (fields.timeZoneName === undefined) throw new Error("Static export timestamp has no time zone offset");
  const offset = fields.timeZoneName === "GMT" ? "+00:00" : fields.timeZoneName.replace("GMT", "");
  return { iso: `${day}T${fields.hour}:${fields.minute}:${fields.second}${offset}`, filename: `${day}-${fields.hour}${fields.minute}`,
    words: `${new Intl.DateTimeFormat("en-US", { timeZone: zone, dateStyle: "full" }).format(date)} at ${new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(date)}` };
}

/** Plain-language gaps are limited to things that could not render or need a server.
 * The full machine diagnostics, including assets a crawl could not discover, stay in capture metadata.
 * @complexity O(report entries + exported file count).
 */
export function readmeText({ name, words, metadata, rendered }: { name: string; words?: string | undefined; metadata: Omit<StaticSiteMetadata, "exportedAt"> & { exportedAt?: string | undefined }; rendered: { files: readonly { path: string }[]; publicOrigin?: string | undefined } }, { downloadTheme }: { downloadTheme?: string | undefined } = {}): Buffer {
  const redirects = new Set(metadata.redirectFiles?.map(file => downloadTheme === undefined ? file : `sites/${downloadTheme}/${file}`));
  const { pages, images, videos } = copyCounts({ files: rendered.files.filter(file => !redirects.has(file.path)) });
  const lines = [`${name} — static copy`, ...(words === undefined ? [] : [`Exported: ${words} (${metadata.exportedAt})`]), `Theme: ${metadata.theme}`,
    `Contains: ${pages} pages and posts, ${images} ${images === 1 ? "image" : "images"}, ${videos} ${videos === 1 ? "video" : "videos"}.`,
    ...(downloadTheme === undefined ? ["Open with any static web host (links start at the site root)."] : [
      'To look at it: extract the ZIP, then open index.html in your browser. It lists every exported theme and page.',
      `To publish it by hand: upload sites/${downloadTheme}/ and media/ together, keeping them side by side.`,
      "Page, asset, social images and llms.txt links are relative to their containing files; external links keep their URLs.",
    ]),
    ...staticCopyLimitations({ metadata, publicOrigin: rendered.publicOrigin }, { download: downloadTheme !== undefined })];
  return Buffer.from([...lines, ""].join("\n"));
}

/** Share the README's offline findings with the ZIP result, including the same media redaction. */
export function staticCopyLimitations({ metadata, publicOrigin }: { metadata: Pick<StaticSiteMetadata, "skipped" | "failed">; publicOrigin?: string | undefined }, { download = false }: { download?: boolean } = {}): string[] {
  const serverNotes = [...new Set(metadata.skipped.references.map(reference => `${serverFeatureName({ url: reference.url })} on ${reference.page}.`))];
  const lines = [...serverNotes.map(note => `Needs a server (does not work in this copy): ${note}`),
    ...metadata.failed.routes.map(item => `Not included: Page ${item.path} could not be rendered.`),
    ...metadata.failed.assets.map(item => failedAssetNote({ url: item.url }))];
  // Without a public origin these discovery and SEO features require omissions documented in the README.
  if (!publicOrigin) lines.push("No public domain is set, so sitemap.xml was left out.",
    "The Sitemap line in robots.txt was removed and feed.xml was left out because both need absolute public URLs.",
    download ? "Canonical and og:url metadata and JSON-LD url/@id values were removed."
      : "Canonical and og:url metadata and JSON-LD url/@id values were removed; social images and llms.txt links use paths starting at the site root.");
  return lines;
}

/** A denied media response can be a private Library document; its identifier must not reach README. */
function failedAssetNote({ url }: { url: string }, _options = {}): string {
  if (url.startsWith("/m/")) return "Not included: A media file could not be copied.";
  return `Not included: File ${url} could not be copied.`;
}

/** Server-only links and removed form actions share the same per-page README disclosure. */
function serverFeatureName({ url }: { url: string }, _options = {}): string {
  if (url === "/signin") return "Sign in";
  return url.startsWith("/forms/contact/") ? "Contact form" : "Form";
}

/** Count delivered HTML pages (excluding the error document) and image/video files. */
function copyCounts({ files }: { files: readonly { path: string }[] }, _options = {}) {
  return { pages: files.filter(file => path.posix.basename(file.path) !== "404.html" && /\.html$/i.test(file.path)).length,
    images: files.filter(file => /\.(?:avif|webp|png|jpe?g|gif|svg|ico)$/i.test(file.path)).length,
    videos: files.filter(file => /\.(?:mp4|webm|mov|m4v|ogv)$/i.test(file.path)).length };
}

/** Only downloadable copies disable backend forms; the normal exporter retains publish receivers. */
function downloadableFiles({ files, publicOrigin, basePath, pages, sourceEdits }: { files: { path: string; content: Buffer }[]; publicOrigin?: string | undefined; basePath?: string | undefined; pages: ReadonlyMap<string, string>; sourceEdits: DownloadHtmlSourceEdits }, _options = {}) {
  const references: ExportReport["droppedReferences"] = [];
  const rewritten = files.map(file => {
    if (!/\.html$/i.test(file.path)) return file;
    const page = pages.get(file.path) ?? "/" + file.path.replace(/(?:\/)?index\.html$/, "");
    const result = downloadForms({ html: file.content.toString(), page, publicOrigin, basePath, sourceEdits });
    references.push(...result.removed, ...result.serverLinks);
    return { ...file, content: Buffer.from(result.html) };
  });
  return { files: rewritten, references };
}

/** The report carries the exact bytes/layout written by the existing exporter. No second renderer. */
function reportFiles({ report }: { report: ExportReport }, _options = {}) {
  return [...report.routes.succeeded, ...report.assets.succeeded].map(file => ({ path: file.outputFile.replaceAll("\\", "/"), content: Buffer.from(file.data) }));
}

/** Prepare report bytes and disclosures once for downloadable ZIPs and repository commits.
 * The publisher and CLI keep the renderer's original forms and layout.
 * @complexity O(export bytes + report entries), no effects.
 */
export function prepareStaticReport({ report, sourceEdits }: { report: ExportReport; sourceEdits: DownloadHtmlSourceEdits }, _options = {}): Pick<StaticSiteMetadata, "routes" | "redirectFiles" | "failed" | "skipped"> & { files: { path: string; content: Buffer }[]; publicOrigin?: string | undefined; basePath?: string | undefined } {
  const downloads = downloadableFiles({ files: reportFiles({ report }), publicOrigin: report.publicOrigin, basePath: report.basePath, sourceEdits,
    // The error document's route is the exporter's internal 404 probe; README names its file instead.
    pages: new Map(report.routes.succeeded.map(route => [route.outputFile, route.kind === "not-found" ? `/${route.outputFile}` : route.path])) });
  return { files: downloads.files, publicOrigin: report.publicOrigin, basePath: report.basePath, routes: report.routes.succeeded.map(route => route.path),
    redirectFiles: report.routes.succeeded.filter(route => route.kind === "redirect").map(route => route.outputFile),
    failed: { routes: report.routes.failed, assets: report.assets.failed },
    skipped: { routes: report.skippedManifestEntries, assets: report.unreferencedThemeFiles, references: downloads.references } };
}

function copyFailure({ host, failure, step, message }: { host: StaticCopyHost; failure: unknown; step: string; message: string }): string {
  return recordFailureCopy({ error: failure, step, operation: "backup.static-copy", message }, { reporter: host.reporter });
}

/** Retain already-written files if the exporter throws before it can return a report. Never follow links. */
async function partialFiles({ outputDir }: { outputDir: string }, _options = {}) {
  const files: { path: string; content: Buffer }[] = [];
  for (const name of await readdir(outputDir, { recursive: true })) {
    const target = path.join(outputDir, name);
    if ((await lstat(target)).isFile()) files.push({ path: name.split(path.sep).join("/"), content: await readFile(target) });
  }
  return files;
}

/** Render through the injected owner. A thrown render becomes a disclosed failure, retaining partial output. */
async function renderCopy({ ports, host, outputDir, themeId, publicUrl }: { ports: StaticSitePorts; host: StaticCopyHost; outputDir: string; themeId?: string | undefined; publicUrl?: string | undefined }, _options = {}) {
  try {
    if (!ports.render) throw new Error("Static export has no renderer");
    const report = await ports.render({ outputDir, clean: true, ...(publicUrl === undefined ? {} : { publicUrl }), ...(themeId === undefined ? {} : { themeId }) });
    return prepareStaticReport({ report, sourceEdits: host.sourceEdits });
  } catch (error) {
    const downloads = downloadableFiles({ files: await partialFiles({ outputDir }), pages: new Map(), sourceEdits: host.sourceEdits });
    return { files: downloads.files, publicOrigin: undefined, basePath: undefined, routes: [], redirectFiles: [],
      failed: { routes: [{ path: "(export)", kind: "export", reason: copyFailure({ host, failure: error, step: "Render static copy", message: "Could not render the complete static copy." }) }], assets: [] },
      skipped: { routes: [], assets: [], references: downloads.references } };
  }
}

/** Attach the stamp to a useful render; a 404 probe alone is not a renderable site. */
async function stampedCopy({ ports, host, outputDir, themeId, publicUrl }: { ports: StaticSitePorts; host: StaticCopyHost; outputDir: string; themeId?: string | undefined; publicUrl?: string | undefined }, _options = {}): Promise<StaticSiteCopy> {
  const context = await ports.context();
  const stamp = exportStamp({ date: ports.now(), timeZone: context.timeZone });
  const rendered = await renderCopy({ ports, host, outputDir, themeId, publicUrl });
  if (!rendered.files.some(file => file.path !== "404.html" && /\.html$/i.test(file.path))) return { reason: rendered.failed.routes[0]?.reason ?? "The exporter produced no HTML pages." };
  const metadata: StaticSiteMetadata = { exportedAt: stamp.iso, theme: context.theme, routes: rendered.routes, failed: rendered.failed, skipped: rendered.skipped, redirectFiles: rendered.redirectFiles };
  const slug = host.fileStem({ name: context.name });
  return { metadata, filename: `${slug}-static-${stamp.filename}.zip`, siteSlug: context.slug, themeId: context.themeId ?? context.theme, publicOrigin: rendered.publicOrigin, basePath: rendered.basePath, readme: { name: context.name, words: stamp.words },
    files: [...rendered.files, { path: "README.txt", content: readmeText({ name: context.name, words: stamp.words, metadata, rendered }) }] };
}

/**
 * Captures a fresh static copy, deleting the isolated folder after success or failure.
 * Missing render support, render/cleanup errors or zero written pages cannot block a backup.
 * @complexity O(export bytes + report entries), buffered like the existing backup ZIP.
 */
export async function captureStaticSite({ ports, host }: { ports: StaticSitePorts; host: StaticCopyHost }, { themeId, publicUrl, tempRoot }: { themeId?: string | undefined; publicUrl?: string | undefined; tempRoot?: OwnedTempRootScope | undefined } = {}): Promise<StaticSiteCopy> {
  if (!ports.render) return { reason: "Static exporter is unavailable in this context." };
  if (tempRoot) {
    // A host-owned root: `stampedCopy` reads every rendered file back into memory before `work` settles,
    // so the owned root (and its lock) outlive that read and the host's temp-root tidy cannot remove it.
    try {
      return await tempRoot({ work: ({ root }) => stampedCopy({ ports, host, outputDir: root, themeId, publicUrl }).catch((error: unknown): StaticSiteCopy => ({ reason: copyFailure({ host, failure: error, step: "Write static copy", message: "Could not write the static copy." }) })) });
    } catch (error) { return { reason: copyFailure({ host, failure: error, step: "Prepare static copy folder", message: "Could not prepare the folder for the static copy." }) }; }
  }
  let outputDir: string | undefined;
  let copy: StaticSiteCopy;
  try {
    outputDir = await mkdtemp(path.join(tmpdir(), host.tempPrefix));
    copy = await stampedCopy({ ports, host, outputDir, themeId, publicUrl });
  } catch (error) { copy = { reason: copyFailure({ host, failure: error, step: "Write static copy", message: "Could not write the static copy." }) }; }
  try { if (outputDir) await rm(outputDir, { recursive: true, force: true }); }
  catch (error) { copy = { reason: copyFailure({ host, failure: error, step: "Clean up static copy folder", message: "Could not remove the temporary folder for the static copy." }) }; }
  return copy;
}
