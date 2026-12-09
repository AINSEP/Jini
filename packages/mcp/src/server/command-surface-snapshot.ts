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
  if (descriptor && descriptor.inputSchema != null) return inspectCommand(descriptor);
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

function prepareSnapshot(commands: readonly SurfaceCommand[], schema: CommandSchema, report: (id: string, reason: string) => void, reservedId: string) {
  const byId = new Map<string, { original: SurfaceCommand; availability: ReturnType<typeof inspectCommand> }>();
  const enricher = createSearchEnricher({ marker: '\n[search vocabulary]\n', keywords: {}, questions: {} });
  const rows = commands.flatMap(original => {
    const { id } = original;
    if (id === reservedId) throw new SnapshotCommandError(id, 'reserved');
    if (byId.has(id)) throw new SnapshotCommandError(id, 'duplicate');
    try {
      if (!isPublicCommand(original)) return [];
      const availability = prepareCommand(original, schema);
      byId.set(id, { original, availability });
      if ('reason' in availability) return [];
      return [indexedRow({ original, descriptor: availability.descriptor }, enricher)];
    } catch (cause) {
      throw new SnapshotCommandError(id, 'prepare', { cause });
    }
  });
  const index = createMemoryCatalog(rows);
  for (const [id, { availability }] of byId) if ('reason' in availability) report(id, availability.reason);
  return { byId, index };
}

type CommandPreparationFault = 'duplicate' | 'prepare' | 'reserved';

function commandPreparationMessage(id: string, fault: CommandPreparationFault): string {
  if (fault === 'reserved') return `Command ${id} is reserved for tool result paging.`;
  return fault === 'duplicate' ? `Duplicate command ${id}.` : `Could not prepare command ${id}.`;
}

class SnapshotCommandError extends Error {
  constructor(readonly commandId: string, fault: CommandPreparationFault, options?: ErrorOptions) {
    super(commandPreparationMessage(commandId, fault), options);
  }
}

function isPublicCommand(command: SurfaceCommand): boolean {
  const metadata = { value: command.metadata };
  return !isNonArrayRecord(metadata) || metadata.value.callerScope !== 'host-only';
}

export type PreparedSnapshot = ReturnType<typeof prepareSnapshot>;

/** Capture one immutable index per registry revision, with no permissions cached across calls. */
export function commandSnapshots(source: Source, schema: CommandSchema, report: (id: string, reason: string) => void, reservedId: string) {
  const prepare = (commands: readonly SurfaceCommand[]) => prepareSnapshot(commands, schema, report, reservedId);
  if (isStaticSource(source)) {
    const snapshot = prepare(source);
    return () => snapshot;
  }
  return liveSnapshots({ source, prepare, report });
}

function liveSnapshots({ source, prepare, report }: {
  source: LiveCommands; prepare: (commands: readonly SurfaceCommand[]) => PreparedSnapshot;
  report: (id: string, reason: string) => void;
}) {
  // Validate and index the initial revision before advertising the surface.
  const first = readRevision(source);
  let cached = prepare(first.list());
  let accepted = first.revision;
  let attempted = first.revision;
  let unreadable = false;
  return () => {
    const next = orFallbackSync({ work: () => readRevision(source), fallback: undefined, step: 'Read live command registry revision' });
    if (!next) {
      if (!unreadable) report('registry', 'Could not read the command registry revision. Keeping the last good commands.');
      unreadable = true;
      return cached;
    }
    unreadable = false;
    if (Object.is(next.revision, attempted)) return cached;
    attempted = next.revision;
    if (Object.is(next.revision, accepted)) return cached;
    const prepared = orFallbackSync({ work: () => prepare(next.list()), fallback: undefined, step: 'Prepare live command registry revision' },
      { observe: ({ error }) => reportRejectedSnapshot(error, report) });
    if (prepared) {
      accepted = next.revision;
      cached = prepared;
    }
    return cached;
  };
}

function reportRejectedSnapshot(error: unknown, report: (id: string, reason: string) => void): void {
  if (error instanceof SnapshotCommandError) {
    report(error.commandId, `${error.message} Keeping the last good commands.`);
  } else {
    report('registry', 'Could not prepare the command registry revision. Keeping the last good commands.');
  }
}

function readRevision(source: LiveCommands) {
  if (typeof source === 'function') {
    const { revision, commands } = source();
    return { revision: requireRevision(revision), list: () => commands };
  }
  return { revision: requireRevision(registryRevision(source)), list: () => source.list({}) };
}

function requireRevision(revision: string | number | undefined): string | number {
  if (revision === undefined) throw new Error('Live commands require a registry revision.');
  return revision;
}

function registryRevision(registry: Exclude<LiveCommands, Function>) {
  return typeof registry.revision === 'function' ? registry.revision() : registry.revision ?? toolRegistryRevision({ registry });
}
