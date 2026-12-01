import type { RateLimiter, RouteInputContext } from "@jini-ai/core/contracts/server";
import { fileResponse, type BufferedFileRoute } from "./file-response.js";
import type { AgentPluginExport } from "@jini-ai/core/contracts/site/agent-plugins-manifest";

/**
 * @file `PLUGIN_EXPORT_FILE` — `GET <prefix>/:pluginId/:component/<path>`: the public declarative export
 * assets (stylesheet, PNG/SVG artwork, declared package scripts) a plugin's page exports reference.
 * Templates and undeclared files are never served.
 *
 * Server-neutral raw spec (K1 §9.3): the host injects the limiter and the export catalog (the enabled
 * packages and the contained asset read) and resolves the client address (`requestFacts`) under its own
 * proxy-trust policy. `bufferedReply` keeps the hand-written route's `res.send` wire: `Content-Length`, the
 * host's weak ETag and a bodiless 304 for a fresh GET/HEAD.
 */

/** One catalog entry: the plugin that owns the exports, whether it is enabled, and its declared exports. */
interface PluginExportOwner<Plugin extends { readonly pluginId: string } = { readonly pluginId: string }> {
  readonly enabled: boolean;
  readonly plugin: Plugin;
  readonly exports: Readonly<Record<string, AgentPluginExport>>;
}

/** What the host injects. `Owner.plugin` is passed back to `readAsset` untouched. */
interface PluginExportFilesRouteDeps<Owner extends PluginExportOwner = PluginExportOwner> {
  readonly workspaceId: string;
  /** Charged once per request with the client address, before any catalog I/O. */
  readonly limiter: Pick<RateLimiter, "check">;
  readonly source: {
    /** Every package that declares exports, enabled or not. */
    readonly list: (required: { readonly workspaceId: string }) => Promise<readonly Owner[]>;
    /** One declared file through the host's contained read. */
    readonly readAsset: (required: { readonly plugin: Owner["plugin"]; readonly filename: string }) => Promise<string | Uint8Array>;
  };
}

/** The only public export file kinds: stylesheet, PNG/SVG artwork and declared scripts. */
const EXPORT_FILE_TYPES: Readonly<Record<string, string>> = { ".css": "text/css; charset=utf-8", ".png": "image/png", ".svg": "image/svg+xml", ".js": "text/javascript; charset=utf-8" };

/** The content type for a path this export declares as a servable package file; undefined refuses it.
 * @complexity O(e + a) over the export's declared scripts and assets.
 */
function servedFileType({ entry, path }: { readonly entry: AgentPluginExport; readonly path: string }, _options = {}): string | undefined {
  // A remote script is declared by URL and loaded from its own host; only package files are served here.
  const scripts = (entry.scripts ?? []).filter((script) => !script.startsWith("https://"));
  const declared = [entry.styles, ...Object.values(entry.assets ?? {}), ...scripts];
  const type = EXPORT_FILE_TYPES[path.slice(path.lastIndexOf(".")).toLowerCase()];
  // An unknown extension (e.g. a declared .html) is refused, never served under an image type.
  // JavaScript is served only from `scripts`; a .js path declared under assets is still refused.
  if (!type || !declared.includes(path) || (type.startsWith("text/javascript") && !scripts.includes(path))) return undefined;
  return type;
}

/** Match URL ids/path against declarations before any file read; no URL path is joined to disk.
 * @complexity O(p + e + a) catalog, export and declared asset scans, then one contained read.
 */
async function resolveFile<Owner extends PluginExportOwner>(
  { deps, pluginId, component, path }: { readonly deps: PluginExportFilesRouteDeps<Owner>; readonly pluginId: string; readonly component: string; readonly path: string },
  _options = {},
): Promise<{ readonly body: string | Uint8Array; readonly type: string } | undefined> {
  const packages = await deps.source.list({ workspaceId: deps.workspaceId });
  const owners = packages.filter((item) => item.enabled && item.plugin.pluginId === pluginId);
  const owner = owners.length === 1 ? owners[0] : undefined;
  const entry = owner && Object.entries(owner.exports).find(([name]) => name === component)?.[1];
  const type = entry ? servedFileType({ entry, path }) : undefined;
  if (!owner || !type) return undefined;
  return { body: await deps.source.readAsset({ plugin: owner.plugin, filename: path }), type };
}

/** Preserve export isolation and binary content types after the common client/limiter gate. */
async function readFile<Owner extends PluginExportOwner>({ raw, deps }: { readonly raw: RouteInputContext; readonly deps: PluginExportFilesRouteDeps<Owner> }) {
  const file = await resolveFile({ deps, pluginId: String(raw.params.pluginId), component: String(raw.params.component), path: String(raw.params[0]) });
  return file ? { body: file.body, headers: {
    "Content-Type": file.type, "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox",
    "Referrer-Policy": "no-referrer", "Cache-Control": "public, max-age=60",
  } } : undefined;
}

/**
 * Rate-limit before catalog I/O. SVG is an inert image even when navigated to directly.
 * @complexity One catalog scan and one declared file read per allowed request.
 */
export function createPluginExportFilesRoute<Owner extends PluginExportOwner = PluginExportOwner>(required: { readonly pathPrefix: string }, _optional: Record<string, never> = {}): BufferedFileRoute<PluginExportFilesRouteDeps<Owner>> {
  return {
    method: "get",
    path: `${required.pathPrefix}/:pluginId/:component/*`,
    requestFacts: true,
    bufferedReply: true,
    async handle({ raw, deps }) {
      // Export throttling historically uses HTML text, without the surface refusal's nosniff.
      return fileResponse({ raw, deps, rateLimitHeaders: { "Cache-Control": "no-store", "Content-Type": "text/html; charset=utf-8" }, readFile });
    },
  };
}
