import { createLabCatalog, type Catalog } from '@jini-ai/protocol/a2ui';
import type { CanvasCatalog, CanvasChildSlot } from './document.js';
import { propsJsonSchema, type CanvasZodSchema } from './json-schema.js';

interface ComponentMetadata {
  readonly id: string;
  readonly provider: string;
  readonly capabilities: readonly string[];
  readonly description?: string;
}

export interface CanvasComponentManifest extends ComponentMetadata {
  readonly propsSchema: CanvasZodSchema;
}

export type CanvasCatalogBuilder = (
  input: { readonly catalogId: string; readonly registry: { list(): readonly CanvasComponentManifest[] } },
  options: { readonly base: Catalog },
) => Catalog;

export interface CanvasCatalogSearchHit extends ComponentMetadata {
  readonly score: number;
}

export interface CanvasCatalogDescription extends ComponentMetadata {
  readonly propsSchema: Readonly<Record<string, unknown>>;
}

/** Fits the daemon's injected ComponentCatalogQuery without depending on the daemon or browser. */
export interface CanvasCatalogQuery {
  readonly search: (input: { readonly query: string }, options?: { readonly limit?: number | undefined }) => readonly CanvasCatalogSearchHit[];
  readonly describe: (input: { readonly id: string }) => CanvasCatalogDescription | null;
}

const BASIC = [
  ['Column', 'layout', 'Arrange children vertically'],
  ['Row', 'layout', 'Arrange children horizontally'],
  ['Text', 'text', 'Show text or a data binding'],
  ['Card', 'layout', 'Frame a single child'],
  ['Button', 'action', 'Request an authorized host action'],
] as const;

class CanvasCatalogConfigurationError extends Error {}

function canvasBase(): Catalog {
  const base = createLabCatalog({});
  // The protocol catalog also includes components the shared renderer cannot draw and demo functions.
  return { ...base, components: new Map(BASIC.map(([id]) => [id, base.components.get(id)!])), functions: new Map() };
}

function manifestMetadata({ id, provider, description, capabilities }: CanvasComponentManifest): ComponentMetadata {
  return { id, provider, capabilities, ...(description === undefined ? {} : { description }) };
}

function metadata(manifests: readonly CanvasComponentManifest[]): Map<string, ComponentMetadata> {
  const entries = new Map<string, ComponentMetadata>(BASIC.map(([id, capability, description]) =>
    [id, { id, provider: 'a2ui.basic', capabilities: [capability], description }]));
  for (const manifest of manifests) {
    if (entries.has(manifest.id)) throw new CanvasCatalogConfigurationError(`Duplicate Canvas component: ${manifest.id}`);
    entries.set(manifest.id, manifestMetadata(manifest));
  }
  return entries;
}

function score(entry: ComponentMetadata, terms: readonly string[]): number {
  const text = [entry.id, entry.provider, entry.description, ...entry.capabilities].join(' ').toLowerCase();
  return terms.filter(term => text.includes(term)).length;
}

function catalogQuery(runtime: Catalog, entries: ReadonlyMap<string, ComponentMetadata>): CanvasCatalogQuery {
  return {
    search: ({ query }, { limit = 10 } = {}) => {
      const terms = [...new Set(query.toLowerCase().match(/[^\s]+/g) ?? [])];
      const hits = [...entries.values()].map(entry => ({ ...entry, score: score(entry, terms) }));
      return hits.filter(hit => hit.score > 0).sort((a, b) => b.score - a.score).slice(0, Math.max(0, limit));
    },
    describe: ({ id }) => {
      const entry = entries.get(id);
      const spec = runtime.components.get(id);
      if (!entry || !spec) return null;
      // The protocol base supplies Zod 3 schemas; host manifests may supply either major to the injected builder.
      return { ...entry, propsSchema: propsJsonSchema({ schema: spec.propsSchema }) };
    },
  };
}

/** Use UI's buildA2uiCatalogFromRegistry at composition. The same manifest snapshot feeds discovery. */
export function createCanvasCatalog({ catalogId, manifests, buildCatalog }: {
  readonly catalogId: string; readonly manifests: readonly CanvasComponentManifest[]; readonly buildCatalog: CanvasCatalogBuilder;
}, { childSlots }: { readonly childSlots?: ReadonlyMap<string, CanvasChildSlot> } = {}): {
  readonly catalog: CanvasCatalog; readonly query: CanvasCatalogQuery;
} {
  const entries = metadata(manifests);
  const runtime = buildCatalog({ catalogId, registry: { list: () => manifests } }, { base: canvasBase() });
  if (runtime.catalogId !== catalogId || runtime.components.size !== entries.size) {
    throw new CanvasCatalogConfigurationError('Canvas catalog builder did not preserve the component inventory');
  }
  for (const id of entries.keys()) {
    if (!runtime.components.has(id)) throw new CanvasCatalogConfigurationError(`Missing Canvas component: ${id}`);
  }
  return { catalog: { runtime, ...(childSlots ? { childSlots } : {}) }, query: catalogQuery(runtime, entries) };
}
