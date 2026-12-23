import { isNonArrayRecord } from '@jini-ai/core/records';
import { toolRegistryRevision, type ToolDescriptor } from '@jini-ai/core';
import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import { createMemoryCatalog } from '@jini-ai/core/tool-catalog-memory';
import { discoveryInputSignature } from '@jini-ai/core/tool-call-text';
import { catalogProvenance, type ToolSearchEngine } from '@jini-ai/core/tool-search-ranker';
import { inspectCommand } from './command-validation.js';
import type { CommandDefinition, CommandSurfaceHost, LiveCommands, SurfaceCommand, UnavailableTool } from './command-surface-types.js';
import { commandSource } from './tools/tool-catalog-tools.js';

export type CommandSchema = (input: unknown) => unknown;
type Source = CommandSurfaceHost['commands'];
type Report = (id: string, reason: string, source?: string) => void;

export function isStructuralCommand(command: SurfaceCommand): command is CommandDefinition {
  return 'input' in command;
}

export function isStaticSource(source: Source): source is readonly SurfaceCommand[] {
  return Array.isArray(source);
}

function descriptorOf(command: CommandDefinition, schema: CommandSchema): ToolDescriptor {
  const { id, description, purpose, input, readOnly, usageNotes } = command;
  const descriptor = { id, description, inputSchema: schema(input), ...(readOnly === undefined ? {} : { readOnly }),
    ...(usageNotes === undefined ? {} : { usageNotes }), ...(purpose === undefined ? {} : { purpose }) };
  // Read optional metadata inside core's example check, never inside schema conversion.
  return Object.defineProperty(descriptor, 'inputExample', { get: () => command.example, enumerable: true });
}

function withStatus(checked: ReturnType<typeof inspectCommand<ToolDescriptor>>, unavailableReason: string | undefined) {
  // A schema diagnostic takes precedence when there is no safe contract to dispatch.
  if (unavailableReason === undefined || 'reason' in checked) return checked;
  return { ...checked, descriptor: { ...checked.descriptor, unavailableReason } };
}

function prepareCommand(original: SurfaceCommand, schema: CommandSchema) {
  if (!isStructuralCommand(original)) {
    // Preserve lazy example access while checking the schema independently of authored status.
    const fields = Object.getOwnPropertyDescriptors(original);
    Reflect.deleteProperty(fields, 'unavailableReason');
    const descriptor = Object.defineProperties({}, fields) as ToolDescriptor;
    return withStatus(inspectCommand(descriptor, { generateExample: false }), original.unavailableReason);
  }
  const descriptor = orFallbackSync({
    work: () => descriptorOf(original, schema), fallback: undefined, step: 'Read command input schema',
  });
  if (descriptor && descriptor.inputSchema != null) return withStatus(inspectCommand(descriptor), original.unavailableReason);
  const { id, description, readOnly } = original;
  return inspectCommand({ id, description, ...(readOnly === undefined ? {} : { readOnly }),
    unavailableReason: `Command "${id}" is unavailable because its input schema could not be read.` });
}

function structuralSearchPhrases(command: CommandDefinition): readonly string[] {
  // Structural hosts can carry their own metadata; read only the search vocabulary shape.
  const metadata = { value: command.metadata };
  if (!isNonArrayRecord(metadata)) return [];
  const search = { value: metadata.value.search };
  if (!isNonArrayRecord(search)) return [];
  const { queries } = search.value;
  return Array.isArray(queries) ? queries.filter(phrase => typeof phrase === 'string') : [];
}

function searchPhrasesFor(original: SurfaceCommand, descriptor: ToolDescriptor): readonly string[] {
  return isStructuralCommand(original) ? structuralSearchPhrases(original) : descriptor.metadata?.search?.queries ?? [];
}

function indexedRow({ original, descriptor }: { original: SurfaceCommand; descriptor: ToolDescriptor }) {
  const { id, description = id, purpose, inputSchema, metadata } = descriptor;
  // Structural command aliases are search vocabulary. Only registered descriptor copy is public.
  const structural = isStructuralCommand(original);
  const authoredKeywords = structural ? original.keywords?.join(' ') : descriptor.keywords;
  const keywords = [authoredKeywords, metadata?.search?.keywords].filter(Boolean).join(' ');
  // Index authored notes only. Command inspection can append generated example instructions.
  // Every row carries keywords and usage notes, even empty, so all rows index the same fields.
  return { id, inputSchema, inputSignature: discoveryInputSignature({ inputSchema }), source: 'command',
    ...catalogProvenance(commandSource(original), metadata),
    description, ...(purpose === undefined ? {} : { purpose }), keywords, usageNotes: original.usageNotes ?? '',
    searchPhrases: searchPhrasesFor(original, descriptor) };
}

function createDefaultIndex(rows: readonly ReturnType<typeof indexedRow>[], engine: ToolSearchEngine | undefined) {
  const { search, describe } = createMemoryCatalog(rows, { engine });
  // Blank input would return the whole memory catalog, and punctuation can match incidental separators.
  // Neither is evidence for a command match.
  return { describe, search: (request: Parameters<typeof search>[0], options?: Parameters<typeof search>[1]) =>
    /[\p{L}\p{N}]/u.test(request.query) ? search(request, options) : [] };
}

type SnapshotEntries = Map<string, { original: SurfaceCommand; availability: ReturnType<typeof inspectCommand> }>;

function prepareRow({ original, schema, byId, reservedId }: {
  original: SurfaceCommand; schema: CommandSchema; byId: SnapshotEntries;
  reservedId: string;
}) {
  const { id } = original;
  if (id === reservedId) throw new SnapshotCommandError(id, 'reserved');
  if (byId.has(id)) throw new SnapshotCommandError(id, 'duplicate');
  try {
    const availability = prepareCommand(original, schema);
    byId.set(id, { original, availability });
    // Keep quarantined descriptors available for diagnosis without indexing them as candidates.
    return 'reason' in availability ? [] : [indexedRow({ original, descriptor: availability.descriptor })];
  } catch (cause) {
    throw new SnapshotCommandError(id, 'prepare', { cause });
  }
}

function prepareSnapshot(
  { commands, schema, report, reservedId, revision }: { commands: readonly SurfaceCommand[]; schema: CommandSchema; report: Report; reservedId: string; revision: string | number },
  { live = false, engine }: { live?: boolean; engine?: ToolSearchEngine | undefined } = {},
) {
  const byId: SnapshotEntries = new Map();
  const rejected = new Map<string, UnavailableTool>();
  const rows = commands.flatMap(original => {
    try { return prepareRow({ original, schema, byId, reservedId }); }
    catch (error) {
      if (!live || !(error instanceof SnapshotCommandError)) throw error;
      if (!rejected.has(error.commandId)) rejected.set(error.commandId, commandRejection(error, original));
      return [];
    }
  });
  // Collect live faults in one pass for CI, but never publish a partial revision.
  if (rejected.size) throw new RejectedRevisionError([...rejected.values()]);
  const index = createDefaultIndex(rows, engine);
  const unavailable: UnavailableTool[] = [];
  for (const [id, { original, availability }] of byId) {
    if ('reason' in availability) {
      const source = commandSource(original);
      report(id, availability.reason, source);
      unavailable.push(Object.freeze({ id, source, reason: availability.reason }));
    } else if (availability.exampleDiagnostic !== undefined) {
      report(id, availability.exampleDiagnostic, commandSource(original));
    }
  }
  return { byId, index, unavailable: Object.freeze(unavailable), revision };
}

type CommandPreparationFault = 'duplicate' | 'prepare' | 'reserved';

function commandPreparationMessage(id: string, fault: CommandPreparationFault): string {
  if (fault === 'reserved') return `Command ${id} is reserved for tool result paging.`;
  return fault === 'duplicate' ? `Duplicate command ${id}.` : `Could not prepare command ${id}.`;
}

class SnapshotCommandError extends Error {
  constructor(readonly commandId: string, readonly fault: CommandPreparationFault, options?: ErrorOptions) {
    super(commandPreparationMessage(commandId, fault), options);
  }
}

class RejectedRevisionError extends Error {
  constructor(readonly tools: readonly UnavailableTool[]) {
    super('Could not prepare the command registry revision.');
  }
}

function commandRejection(error: SnapshotCommandError, original: SurfaceCommand): UnavailableTool {
  const source = orFallbackSync({ work: () => commandSource(original), fallback: 'registry', step: 'Read rejected command source' });
  return Object.freeze({ id: error.commandId, source, reason: `${commandPreparationMessage(error.commandId, error.fault)} Keeping the last good commands.` });
}

export type PreparedSnapshot = ReturnType<typeof prepareSnapshot>;

/** Capture one immutable index per registry revision, used by both discovery and execution.
 * Only an accepted revision replaces the cached index; the snapshot records which one it is. */
export function commandSnapshots(
  { source, schema, report, reservedId }: { source: Source; schema: CommandSchema; report: Report; reservedId: string },
  { engine }: { engine?: ToolSearchEngine | undefined } = {},
) {
  const prepare = (
    { commands, revision }: { commands: readonly SurfaceCommand[]; revision: string | number },
    options?: { live?: boolean },
  ) => prepareSnapshot({ commands, schema, report, reservedId, revision }, { ...options, engine });
  if (isStaticSource(source)) {
    const snapshot = prepare({ commands: source, revision: 0 });
    return () => snapshot;
  }
  return liveSnapshots({ source, prepare, report });
}

function liveSnapshots({ source, prepare, report }: {
  source: LiveCommands;
  prepare: (required: { commands: readonly SurfaceCommand[]; revision: string | number }, optional?: { live?: boolean }) => PreparedSnapshot;
  report: Report;
}) {
  // Validate and index the initial revision before advertising the surface.
  const first = readRevision(source);
  let cached = prepare({ commands: first.list(), revision: first.revision });
  let latest = cached;
  let accepted = first.revision;
  let attempted = first.revision;
  let unreadable: PreparedSnapshot | undefined;
  return () => {
    const next = orFallbackSync({ work: () => readRevision(source), fallback: undefined, step: 'Read live command registry revision' });
    if (!next) {
      return unreadable ??= withRejections(latest, [registryRejection('read')], report);
    }
    unreadable = undefined;
    if (Object.is(next.revision, attempted)) return latest;
    attempted = next.revision;
    if (Object.is(next.revision, accepted)) return latest = cached;
    const prepared = orFallbackSync({ work: () => prepare({ commands: next.list(), revision: next.revision }, { live: true }), fallback: undefined, step: 'Prepare live command registry revision' },
      { observe: ({ error }) => { latest = withRejections(cached, revisionRejections(error), report); } });
    if (prepared) {
      accepted = next.revision;
      cached = prepared;
      latest = cached;
    }
    return latest;
  };
}

function registryRejection(step: 'read' | 'prepare'): UnavailableTool {
  return Object.freeze({ id: 'registry', source: 'registry', reason: `Could not ${step} the command registry revision. Keeping the last good commands.` });
}

function revisionRejections(error: unknown): readonly UnavailableTool[] {
  return error instanceof RejectedRevisionError ? error.tools : [registryRejection('prepare')];
}

function withRejections(snapshot: PreparedSnapshot, rejected: readonly UnavailableTool[], report: Report): PreparedSnapshot {
  for (const { id, source, reason } of rejected) report(id, reason, source);
  return { ...snapshot, unavailable: Object.freeze([...snapshot.unavailable, ...rejected]) };
}

function readRevision(source: LiveCommands) {
  if (typeof source === 'function') {
    const current = source();
    // Hosts may expose an expensive command list through a getter. Read only after a revision change.
    return { revision: requireRevision(current.revision), list: () => current.commands };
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
