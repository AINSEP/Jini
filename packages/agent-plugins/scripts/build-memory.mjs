import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { writeFile } from 'node:fs/promises';
import { buildMemoryRegistrations } from '../agent-memory/dist/tools.js';
import { buildMemorySettingsRegistrations } from '../agent-memory/dist/settings-tools.js';

const path = relative => fileURLToPath(new URL(relative, new URL('../agent-memory/', import.meta.url)));
const registrations = [...buildMemoryRegistrations({ store: {} }), ...buildMemorySettingsRegistrations({ db: {}, settings: {} })];
function effect(descriptor) {
  if (descriptor.readOnly) return 'read';
  return descriptor.sideEffects === 'deletes-durable-state' ? 'destructive' : 'write';
}
const tools = registrations.map(({ descriptor }) => ({
  name: descriptor.id,
  purpose: descriptor.purpose,
  description: descriptor.description,
  effect: effect(descriptor),
  module: `tools/${descriptor.id}.mjs`,
  metadata: descriptor.metadata,
  inputSchema: descriptor.inputSchema,
}));
await writeFile(path('./jini-agent-tools.json'), JSON.stringify({ schemaVersion: 1, tools }, null, 2) + '\n');
// Installed plugin modules run from the plugin directory, away from the package dependency tree.
await build({
  entryPoints: [path('./dist/dispatch.js')], outfile: path('./dist/dispatch.bundle.mjs'),
  bundle: true, platform: 'node', format: 'esm', target: 'node22',
});
