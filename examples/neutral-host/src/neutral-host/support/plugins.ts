/**
 * Installs a bundled plugin into the neutral host the way any host would: pack its published
 * directory, then install the archive through the public lifecycle. The directory is found through
 * the package's public subpath export, never a private file path.
 */
import { cp } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { NeutralHost } from './host.ts';

const require = createRequire(import.meta.url);

/** Plugins whose only runtime class is skills: they ship skills, no contribution file and no MCP server. */
export const SKILLS_ONLY_PLUGIN_IDS = [
  'charts-recharts', 'commerce', 'formspree', 'google-forms', 'jev', 'kuinetic', 'opentelemetry', 'posthog',
  'sentry', 'shadcn-ui', 'shopify', 'site-compliance', 'site-import', 'slide-design', 'software-engineering', 'ui-ux-design', 'wordpress',
] as const;

/** The published directory of one bundled plugin. */
export function bundledPluginDir(required: { readonly pluginId: string }, _optional: Record<string, never> = {}): string {
  return dirname(require.resolve(`@jini-ai/agent-plugins/${required.pluginId}`));
}

/** Packs and installs one bundled plugin into the host's workspace. */
export async function installBundledPlugin(required: { readonly host: NeutralHost; readonly pluginId: string }, _optional: Record<string, never> = {}) {
  const { host } = required;
  const packed = await host.lifecycle.packAgentPluginDirectory({ sourceDir: bundledPluginDir({ pluginId: required.pluginId }) });
  return host.lifecycle.installAgentPlugin({ archive: packed.bytes, expectedSha256: packed.sha256,
    archiveReader: host.lifecycle.createBundledSourceArchiveReader({}), layout: host.layout, workspaceId: host.workspaceId });
}

/** Ships one bundled plugin the way a host's boot does: seeding from a source directory records the
 *  digest this build published, which the trust gate for in-process modules requires. */
export async function seedBundledPlugin(required: { readonly host: NeutralHost; readonly pluginId: string }, _optional: Record<string, never> = {}) {
  const { host, pluginId } = required;
  const sourceRoot = join(host.root, 'shipped-plugins', pluginId);
  await cp(bundledPluginDir({ pluginId }), join(sourceRoot, pluginId), { recursive: true });
  return host.lifecycle.seedBundledAgentPlugins({ layout: host.layout, workspaceId: host.workspaceId, sourceRoot });
}
