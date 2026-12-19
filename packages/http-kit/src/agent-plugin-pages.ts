import type { Express, Request, Response } from 'express';
interface TrustedPluginPage {
  readonly pluginId: string;
  readonly readPageText?: (input: { readonly filename: string }) => Promise<string>;
}
type PluginVerdict<Plugin> = { readonly trusted: Plugin } | { readonly refusal: string };
type Fragment = { html: string; assets: readonly string[] };

const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

export interface AgentPluginPageRoutePorts<Plugin extends TrustedPluginPage> {
  /** Authenticate and authorize page access, returning the caller's workspace or undefined. */
  readonly resolveWorkspace: (request: Request) => Promise<string | undefined>;
  readonly findTrustedPluginPackages: (query: { workspaceId: string; filename: string; contribution: string; requireActive: true }) => Promise<readonly PluginVerdict<Plugin>[]>;
  readonly readFragment: (input: { plugin: Plugin; entryPath: string }) => Promise<Fragment>;
  readonly readAsset: (input: { plugin: Plugin; assetPath: string }) => Promise<{ body: Uint8Array; contentType: string; headers: Readonly<Record<string, string>> }>;
}

function unavailable(res: Response): void {
  res.status(404).json({ ok: false, error: { code: 'PLUGIN_PAGE_NOT_FOUND', message: 'The plugin page or requested asset is unavailable.' } });
}

async function readPage<Plugin extends TrustedPluginPage>(plugin: Plugin, ports: AgentPluginPageRoutePorts<Plugin>) {
  // Read the entry declaration from the same active verdict that will serve every file.
  const manifest = JSON.parse(await plugin.readPageText!({ filename: 'plugin.json' }));
  const entryPath: unknown = manifest?.extensions?.jini?.page?.html;
  if (typeof entryPath !== 'string') return undefined;
  return ports.readFragment({ plugin, entryPath });
}

type PageLoad = Promise<Fragment | undefined>;

function loadPage<Plugin extends TrustedPluginPage>(plugin: Plugin, ports: AgentPluginPageRoutePorts<Plugin>, pending: WeakMap<Plugin, PageLoad>): PageLoad {
  const current = pending.get(plugin);
  // One read at a time per verdict so concurrent asset requests cannot revoke one another.
  if (current) return current;
  const loading = readPage(plugin, ports).finally(() => pending.delete(plugin));
  pending.set(plugin, loading);
  return loading;
}

async function servePage<Plugin extends TrustedPluginPage>(
  { res, plugin, assetBase, assetPath, ports, pending }: {
    res: Response; plugin: Plugin; assetBase: string; assetPath: string | undefined;
    ports: AgentPluginPageRoutePorts<Plugin>; pending: WeakMap<Plugin, PageLoad>;
  },
) {
  try {
    const page = await loadPage(plugin, ports, pending);
    if (!page) return unavailable(res);
    // Re-admit against this request's verdict and check membership for this particular page.
    if (assetPath !== undefined) {
      if (!page.assets.includes(assetPath)) return unavailable(res);
      const asset = await ports.readAsset({ plugin, assetPath });
      res.set(asset.headers).type(asset.contentType).send(Buffer.from(asset.body));
      return;
    }
    res.json({ ok: true, value: { html: page.html, assets: page.assets.map(path => assetBase + path) } });
  } catch {
    // Reader refusal can include file details, which must stay off the public response.
    unavailable(res);
  }
}

/** Mounts workspace-authorized fragment and asset endpoints for all declared plugin pages. */
export function registerAgentPluginPageRoutes<Plugin extends TrustedPluginPage>(
  { app, ports }: { app: Express; ports: AgentPluginPageRoutePorts<Plugin> },
  { basePath = '/api/agent-plugins/pages' }: { basePath?: string } = {},
): void {
  const escaped = basePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const route = new RegExp('^' + escaped + '/([^/]+)(?:/assets/(.+))?$');
  const pending = new WeakMap<Plugin, PageLoad>();
  app.get(route, async (req, res, next) => {
    res.set(headers);
    try {
      const workspaceId = await ports.resolveWorkspace(req);
      if (!workspaceId) {
        res.status(403).json({ ok: false, error: { code: 'PLUGIN_PAGE_FORBIDDEN', message: 'Plugin page access requires workspace authorization.' } });
        return;
      }
      const pluginId = req.params[0];
      // Express decodes the captured plugin id, including a namespaced id's slash.
      if (!pluginId) return unavailable(res);
      const verdicts = await ports.findTrustedPluginPackages({ workspaceId, filename: 'plugin.json', contribution: 'plugin pages', requireActive: true });
      const match = verdicts.find(verdict => 'trusted' in verdict && verdict.trusted.pluginId === pluginId);
      if (!match || !('trusted' in match) || !match.trusted.readPageText) return unavailable(res);
      await servePage({ res, plugin: match.trusted, assetBase: basePath + '/' + encodeURIComponent(pluginId) + '/assets/', assetPath: req.params[1], ports, pending });
    } catch (error) {
      next(error);
    }
  });
}
