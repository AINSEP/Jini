import type { ToolDescriptor, ToolHandler, ToolPolicy, ToolRegistration } from '@jini-ai/core';
import { asRecord } from '../manifest.js';
import type { AppearanceService } from './index.js';
import { refuse } from './storage.js';

const empty = { type: 'object', additionalProperties: false } as const;
const string = { type: 'string' } as const;
const settings = { ...empty, properties: { theme: string, mode: { enum: ['light', 'dark', 'system'] },
  font: string, accent: { type: ['string', 'null'] } } } as const;
const importInput = { ...empty, properties: { name: string, css: string, package: {
  ...empty, required: ['manifest', 'css'], properties: {
    manifest: { type: 'object' }, css: string, fonts: { type: 'object', additionalProperties: string },
  },
} }, anyOf: [{ required: ['css'] }, { required: ['package'] }] } as const;

type ToolDefinition = { descriptor: ToolDescriptor; handler: ToolHandler };

function appearanceInput(input: unknown): Record<string, unknown> {
  return asRecord(input) ?? refuse('Appearance input must be an object.');
}

function definitions(appearance: AppearanceService): ToolDefinition[] {
  return [
    { descriptor: { id: 'appearance.get', description: 'Read appearance settings and list available design systems.', readOnly: true, sideEffects: 'none', inputSchema: empty },
      handler: () => appearance.get() },
    { descriptor: { id: 'appearance.set', description: 'Set design system, color mode, font or accent. Use null to reset the accent.', readOnly: false, sideEffects: 'mutates-durable-state', inputSchema: settings },
      handler: ctx => appearance.set(appearanceInput(ctx.input), { signal: ctx.signal }) },
    { descriptor: { id: 'appearance.export', description: 'Export the active design system with manifest, CSS and base64 font files.', readOnly: true, sideEffects: 'none', inputSchema: empty },
      handler: () => appearance.exportActive() },
    { descriptor: { id: 'appearance.import', description: 'Import and activate a package or a token-only theme.css layer.', readOnly: false, sideEffects: 'mutates-durable-state', inputSchema: importInput },
      handler: ctx => appearance.importTheme(appearanceInput(ctx.input), { signal: ctx.signal }) },
  ];
}

/** Ready for registry.register. Set and import write only install-local appearance state
 * under the same host policy. Removing a design system is an owner action, not a tool. */
export function createAppearanceToolRegistrations({ appearance, policy }: {
  appearance: AppearanceService; policy: ToolPolicy;
}): ToolRegistration[] {
  return definitions(appearance).map(({ descriptor, handler }) => ({ descriptor, handler, policy }));
}
