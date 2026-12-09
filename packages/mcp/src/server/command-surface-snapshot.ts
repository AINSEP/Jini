import { isNonArrayRecord, toolRegistryRevision, type ToolDescriptor } from '@jini-ai/core';
import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import { createMemoryCatalog, createSearchEnricher } from '@jini-ai/core/tool-catalog-memory';
import { discoveryInputSignature } from '@jini-ai/core/tool-call-text';
import { inspectCommand } from './command-validation.js';
import type { CommandDefinition, CommandSurfaceHost, LiveCommands, SurfaceCommand } from './command-surface-types.js';

export type CommandSchema = (input: unknown) => unknown;
type Source = CommandSurfaceHost['commands'];

export function isStructuralCommand(command: SurfaceCommand): command is CommandDefinition {
  return 'input' in command;
}

export function isStaticSource(source: Source): source is readonly SurfaceCommand[] {
  return Array.isArray(source);
}

function descriptorOf(command: CommandDefinition, schema: CommandSchema): ToolDescriptor {
  const { id, description, input, example, readOnly, usageNotes } = command;
  return { id, description, inputSchema: schema(input),
    ...(example === undefined ? {} : { inputExample: example }), ...(readOnly === undefined ? {} : { readOnly }),
    ...(usageNotes === undefined ? {} : { usageNotes }) };
}

function prepareCommand(original: SurfaceCommand, schema: CommandSchema) {
  if (!isStructuralCommand(original)) return inspectCommand(original, { generateExample: false });
  const descriptor = orFallbackSync({
    work: () => descriptorOf(original, schema), fallback: undefined, step: 'Read command input schema',
  });
  if (descriptor && descriptor.inputSchema != null) return inspectCommand(descriptor, { generationPolicy: 'safe' });
  const { id, description, readOnly } = original;
  return inspectCommand({ id, description, ...(readOnly === undefined ? {} : { readOnly }),
    unavailableReason: `Command "${id}" is unavailable because its input schema could not be read.` });
}

function indexedRow({ original, descriptor }: { original: SurfaceCommand; descriptor: ToolDescriptor }, enricher: ReturnType<typeof createSearchEnricher>) {
  const { id, description = id, inputSchema } = descriptor;
  const keywords = isStructuralCommand(original) ? original.keywords?.join(' ') : original.metadata?.search?.keywords;
  const metadata = keywords ? { search: { keywords } } : undefined;
  return { id, inputSchema, inputSignature: discoveryInputSignature({ inputSchema }), source: 'command',
    description: enricher.indexedDescription({ id, description, ...(metadata ? { metadata } : {}) }, { includeDoc2query: false }) };
}

function prepareSnapshot(commands: readonly SurfaceCommand[], schema: CommandSchema, report: (id: string, reason: string) => void) {
  const byId = new Map<string, { original: SurfaceCommand; availability: ReturnType<typeof inspectCommand> }>();
  const enricher = createSearchEnricher({ marker: '\n[search vocabulary]\n', keywords: {}, questions: {} });
  const rows = commands.filter(isPublicCommand).map(original => {
    if (byId.has(original.id)) throw new Error(`Duplicate command ${original.id}.`);
    const availability = prepareCommand(original, schema);
    if ('reason' in availability) report(original.id, availability.reason);
    byId.set(original.id, { original, availability });
    return indexedRow({ original, descriptor: availability.descriptor }, enricher);
  });
  return { byId, index: createMemoryCatalog(rows) };
}

function isPublicCommand(command: SurfaceCommand): boolean {
  const metadata = { value: command.metadata };
  return !isNonArrayRecord(metadata) || metadata.value.callerScope !== 'host-only';
}

export type PreparedSnapshot = ReturnType<typeof prepareSnapshot>;

/** Capture one immutable index per registry revision, with no permissions cached across calls. */
export function commandSnapshots(source: Source, schema: CommandSchema, report: (id: string, reason: string) => void) {
  const prepare = (commands: readonly SurfaceCommand[]) => prepareSnapshot(commands, schema, report);
  if (isStaticSource(source)) {
    const snapshot = prepare(source);
    return () => snapshot;
  }
  let cached: { revision: string | number; snapshot: PreparedSnapshot } | undefined;
  const get = () => {
    const next = typeof source === 'function' ? readFunction(source) : readRegistry(source);
    if (cached?.revision !== next.revision) cached = { revision: next.revision, snapshot: prepare(next.list()) };
    return cached!.snapshot;
  };
  function readRegistry(registry: Exclude<LiveCommands, Function>) {
    const revision = typeof registry.revision === 'function' ? registry.revision() : registry.revision ?? toolRegistryRevision({ registry });
    if (revision === undefined) throw new Error('Live commands require a registry revision.');
    return { revision, list: () => registry.list({}) };
  }
  // Validate and index the initial revision before advertising the surface.
  get();
  return get;
}

function readFunction(source: Extract<LiveCommands, Function>) {
  const { revision, commands } = source();
  return { revision, list: () => commands };
}
