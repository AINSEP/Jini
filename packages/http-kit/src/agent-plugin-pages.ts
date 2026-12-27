import type { Express, Request } from 'express';
import { z } from 'zod';
import { sendWebResponse } from './node-response.js';
interface TrustedPluginPage {
  readonly pluginId: string;
  readonly readPageText?: (input: { readonly filename: string }) => Promise<string>;
  readonly archiveDigest?: string;
}
type PluginVerdict<Plugin> = { readonly trusted: Plugin } | { readonly refusal: string };
type Fragment = { html: string; assets: readonly string[] };
export type AgentPluginPageResponse = Fragment & { readonly timeZone?: string };

const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
// Private: the address is authorized per caller, so only that caller's browser may keep the bytes.
const immutable = 'private, max-age=31536000, immutable';

export interface AgentPluginPageRequest {
  readonly workspaceId: string;
  readonly pluginId: string;
  readonly assetPath?: string | undefined;
  /** The digest from a versioned asset address, when present. */
  readonly assetDigest?: string | undefined;
}

export interface AgentPluginPageOptions {
  readonly basePath?: string;
  /** Put the plugin's revision digest in page-file addresses and let browsers keep those files. */
  readonly versionedAssets?: boolean;
  /** Override the URL prefix (including its trailing slash) for the admitted plugin's assets. */
  readonly assetUrlPrefix?: (input: {
    workspaceId: string; pluginId: string; archiveDigest: string | undefined; defaultPrefix: string;
  }) => string;
  /** Build the public response for unavailable pages or assets. Reader error details stay private. */
  readonly unavailableResponse?: (request: AgentPluginPageRequest) => Response | Promise<Response>;
}

export interface AgentPluginPageReaderPorts<Plugin extends TrustedPluginPage> {
  /** Forward `pluginId` to the lifecycle so one page file does not read every installed plugin. */
  readonly findTrustedPluginPackages: (query: { workspaceId: string; filename: string; contribution: string; requireActive: true; pluginId?: string }) => Promise<readonly PluginVerdict<Plugin>[]>;
  /** Resolve the workspace's display timezone for an authorized plugin page. */
  readonly resolveTimeZone?: (input: { workspaceId: string; pluginId: string }) => string | undefined | Promise<string | undefined>;
  readonly readFragment: (input: { plugin: Plugin; entryPath: string }) => Promise<Fragment>;
  readonly readAsset: (input: { plugin: Plugin; assetPath: string }) => Promise<{ body: Uint8Array; contentType: string; headers: Readonly<Record<string, string>> }>;
}

export interface AgentPluginPageRoutePorts<Plugin extends TrustedPluginPage> extends AgentPluginPageReaderPorts<Plugin> {
  /** Authenticate and authorize page access, returning the caller's workspace or undefined. */
  readonly resolveWorkspace: (request: Request) => Promise<string | undefined>;
}

function unavailable(): Response {
  return Response.json({ ok: false, error: { code: 'PLUGIN_PAGE_NOT_FOUND', message: 'The plugin page or requested asset is unavailable.' } }, { status: 404, headers });
}

const navPageManifest = z.object({
  extensions: z.object({ jini: z.object({ page: z.object({
    route: z.string().regex(/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/),
    label: z.string().trim().min(1),
    icon: z.string().trim().min(1).optional(),
    group: z.string().trim().min(1).optional(),
    order: z.number().optional(),
    // Match the fragment reader's package-relative HTML entry grammar.
    html: z.string().refine(path => path.endsWith('.html')
      && path.split('/').every(part => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part))),
  }) }) }),
});

async function readNavEntry<Plugin extends TrustedPluginPage>(verdict: PluginVerdict<Plugin>) {
  if (!('trusted' in verdict)) return undefined;
  const plugin = verdict.trusted;
  if (!plugin.readPageText) return undefined;
  try {
    const result = navPageManifest.safeParse(JSON.parse(await plugin.readPageText({ filename: 'plugin.json' })));
    if (!result.success) return undefined;
    const { html, ...nav } = result.data.extensions.jini.page;
    return { pluginId: plugin.pluginId, ...nav, view: { kind: 'html' as const, entryPath: html } };
  } catch {
    return undefined;
  }
}

/** Reads navigation contributions for a workspace that the host has already authorized. */
async function readAgentPluginPageNav<Plugin extends TrustedPluginPage>({ workspaceId, ports }: {
  workspaceId: string;
  ports: Pick<AgentPluginPageReaderPorts<Plugin>, 'findTrustedPluginPackages'>;
}) {
  const verdicts = await ports.findTrustedPluginPackages({
    workspaceId, filename: 'plugin.json', contribution: 'plugin pages', requireActive: true,
  });
  const entries = await Promise.all(verdicts.map(readNavEntry));
  return entries.filter(entry => entry !== undefined).sort(
    (left, right) => (left.order ?? 0) - (right.order ?? 0) || left.pluginId.localeCompare(right.pluginId),
  );
}

async function readPage<Plugin extends TrustedPluginPage>(plugin: Plugin, ports: AgentPluginPageReaderPorts<Plugin>) {
  // Read the entry declaration from the same active verdict that will serve every file.
  const manifest = JSON.parse(await plugin.readPageText!({ filename: 'plugin.json' }));
  const entryPath: unknown = manifest?.extensions?.jini?.page?.html;
  if (typeof entryPath !== 'string') return undefined;
  return ports.readFragment({ plugin, entryPath });
}

type PageLoad = Promise<Fragment | undefined>;

function loadPage<Plugin extends TrustedPluginPage>(plugin: Plugin, ports: AgentPluginPageReaderPorts<Plugin>, pending: WeakMap<Plugin, PageLoad>): PageLoad {
  const current = pending.get(plugin);
  // One read at a time per verdict so concurrent asset requests cannot revoke one another.
  if (current) return current;
  const loading = readPage(plugin, ports).finally(() => pending.delete(plugin));
  pending.set(plugin, loading);
  return loading;
}

async function servePage<Plugin extends TrustedPluginPage>(
  { plugin, workspaceId, assetBase, assetPath, assetDigest, ports, pending }: {
    plugin: Plugin; workspaceId: string; assetBase: () => string; assetPath: string | undefined; assetDigest: string | undefined;
    ports: AgentPluginPageReaderPorts<Plugin>; pending: WeakMap<Plugin, PageLoad>;
  },
): Promise<Response | undefined> {
  try {
    const page = await loadPage(plugin, ports, pending);
    if (!page) return undefined;
    // Re-admit against this request's verdict and check membership for this particular page.
    if (assetPath !== undefined) {
      if (!page.assets.includes(assetPath)) return undefined;
      const asset = await ports.readAsset({ plugin, assetPath });
      const cache = assetDigest === undefined ? {} : { 'Cache-Control': immutable };
      return new Response(Buffer.from(asset.body), { headers: { ...asset.headers, ...headers, ...cache, 'Content-Type': asset.contentType } });
    }
    const timeZone = await ports.resolveTimeZone?.({ workspaceId, pluginId: plugin.pluginId });
    const prefix = assetBase();
    const value: AgentPluginPageResponse = {
      html: page.html, assets: page.assets.map(path => prefix + path),
      // Preserve the existing JSON shape for hosts without a configured zone.
      ...(timeZone === undefined ? {} : { timeZone }),
    };
    return Response.json({ ok: true, value }, { headers });
  } catch {
    // Reader refusal can include file details, which must stay off the public response.
    return undefined;
  }
}

/** A page handler for native HTTP adapters. Pass only a workspace authorized for this request. */
export function createAgentPluginPageHandler<Plugin extends TrustedPluginPage>(
  { ports }: { ports: AgentPluginPageReaderPorts<Plugin> },
  { basePath = '/api/agent-plugins/pages', versionedAssets = false, assetUrlPrefix, unavailableResponse = unavailable }: AgentPluginPageOptions = {},
) {
  const pending = new WeakMap<Plugin, PageLoad>();
  const handle = async (request: AgentPluginPageRequest): Promise<Response> => {
    const { workspaceId, pluginId, assetPath, assetDigest } = request;
    const verdicts = await ports.findTrustedPluginPackages({ workspaceId, filename: 'plugin.json', contribution: 'plugin pages', requireActive: true, pluginId });
    const match = verdicts.find(verdict => 'trusted' in verdict && verdict.trusted.pluginId === pluginId);
    // Inactive or missing plugins use the same public result as unavailable files.
    if (!match || !('trusted' in match) || !match.trusted.readPageText) return unavailableResponse(request);
    const { archiveDigest } = match.trusted;
    if (assetDigest !== undefined && assetDigest !== archiveDigest) return unavailableResponse(request);
    const version = versionedAssets && archiveDigest ? '/versions/' + archiveDigest : '';
    const defaultPrefix = basePath + '/' + encodeURIComponent(pluginId) + version + '/assets/';
    const assetBase = () => assetUrlPrefix?.({ workspaceId, pluginId, archiveDigest, defaultPrefix }) ?? defaultPrefix;
    const response = await servePage({ plugin: match.trusted, workspaceId, assetBase, assetPath, assetDigest, ports, pending });
    return response ?? unavailableResponse(request);
  };
  return Object.assign(handle, {
    readNav: ({ workspaceId }: { workspaceId: string }) => readAgentPluginPageNav({ workspaceId, ports }),
  });
}

/** Mounts workspace-authorized fragment and asset endpoints for all declared plugin pages. */
export function registerAgentPluginPageRoutes<Plugin extends TrustedPluginPage>(
  { app, ports }: { app: Express; ports: AgentPluginPageRoutePorts<Plugin> },
  { basePath = '/api/agent-plugins/pages', ...options }: AgentPluginPageOptions = {},
): void {
  const escaped = basePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const route = new RegExp('^' + escaped + '/([^/]+)(?:(?:/versions/([a-f0-9]{64}))?/assets/(.+))?$');
  const handle = createAgentPluginPageHandler({ ports }, { basePath, ...options });
  app.get(route, async (req, res, next) => {
    res.set(headers);
    try {
      const workspaceId = await ports.resolveWorkspace(req);
      if (!workspaceId) {
        res.status(403).json({ ok: false, error: { code: 'PLUGIN_PAGE_FORBIDDEN', message: 'Plugin page access requires workspace authorization.' } });
        return;
      }
      // Express decodes the captured workspace plugin id.
      const pluginId = req.params[0];
      const response = pluginId ? await handle({ workspaceId, pluginId, assetDigest: req.params[1], assetPath: req.params[2] }) : unavailable();
      await sendWebResponse({ res, response }, { headOnly: req.method === "HEAD" });
    } catch (error) {
      next(error);
    }
  });
}
