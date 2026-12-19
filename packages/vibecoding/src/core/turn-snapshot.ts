import { createTurnChangeReceipt, type TurnChangeReceipt, type TurnContentChange } from './turn-change-receipts.js';

export type TurnSnapshot =
  | { complete: true; files: ReadonlyMap<string, string> }
  | { complete: false; reason: 'limit' | 'invalid' | 'read' };

type SignalOptions = { signal?: AbortSignal };
type Entry = { id: string; maxBytes: number };
interface Source {
  list: (input: SignalOptions) => AsyncIterable<Entry>;
  read: (input: Entry & SignalOptions) => Promise<Uint8Array>;
  maxTreeBytes: number;
  maxFiles: number;
}

function validLimit(value: number) {
  return Number.isSafeInteger(value) && value >= 0;
}

function decode(bytes: Uint8Array) {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

function validEntry(id: string, maxBytes: number, files: ReadonlyMap<string, string>) {
  return typeof id === 'string' && id.length > 0 && !files.has(id) && validLimit(maxBytes);
}

async function collect(source: Source, options: SignalOptions): Promise<TurnSnapshot> {
  const files = new Map<string, string>();
  let remaining = source.maxTreeBytes;
  for await (const { id, maxBytes } of source.list(options)) {
    options.signal?.throwIfAborted();
    if (files.size >= source.maxFiles) return { complete: false, reason: 'limit' };
    if (!validEntry(id, maxBytes, files)) return { complete: false, reason: 'invalid' };
    const cap = Math.min(remaining, maxBytes);
    const data = await source.read({ ...options, id, maxBytes: cap });
    options.signal?.throwIfAborted();
    if (data.byteLength > cap) return { complete: false, reason: 'limit' };
    const text = decode(data);
    if (text === undefined) return { complete: false, reason: 'invalid' };
    files.set(id, text);
    remaining -= data.byteLength;
  }
  return { complete: true, files };
}

/** The host holds a stable generation and authorizes every listed ID and bounded read. */
export async function captureTurnSnapshot(source: Source, options: SignalOptions = {}): Promise<TurnSnapshot> {
  options.signal?.throwIfAborted();
  if (!validLimit(source.maxTreeBytes) || !validLimit(source.maxFiles)) return { complete: false, reason: 'invalid' };
  try {
    return await collect(source, options);
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    return { complete: false, reason: 'read' };
  } finally {
    options.signal?.throwIfAborted();
  }
}

interface Evidence {
  turnId: string;
  before: TurnSnapshot;
  after: TurnSnapshot;
  attributed: readonly TurnContentChange[];
  foreignIds: ReadonlySet<string>;
}

function attributedEndpoints({ turnId, attributed }: Evidence) {
  const receipt = createTurnChangeReceipt({ turnId, changes: attributed });
  const endpoints = new Map(receipt.changes.map(change => [change.id, change]));
  // Only continuous, unflagged round trips were filtered. Their first value is also their last.
  for (const { id, before } of attributed) {
    if (!endpoints.has(id)) endpoints.set(id, { id, before, after: before });
  }
  return endpoints;
}

/** Reconcile observations with committed ownership evidence without attributing a tree diff. */
export function receiptFromSnapshots(input: Evidence): TurnChangeReceipt {
  const { turnId, before, after, foreignIds } = input;
  const owned = attributedEndpoints(input);
  if (!before.complete || !after.complete) {
    const changes = [...owned.values()].map(change => foreignIds.has(change.id)
      ? { ...change, interleaved: true as const } : change);
    return createTurnChangeReceipt({ turnId, changes }, { untrackedChanges: true });
  }

  const ids = new Set([...before.files.keys(), ...after.files.keys(), ...owned.keys(), ...foreignIds]);
  const changes: TurnContentChange[] = [];
  for (const id of ids) {
    const start = before.files.get(id) ?? null;
    const end = after.files.get(id) ?? null;
    changes.push(reconcile({ id, before: start, after: end }, owned.get(id), foreignIds.has(id)));
  }
  return createTurnChangeReceipt({ turnId, changes });
}

function reconcile(observed: TurnContentChange, change: TurnContentChange | undefined, foreign: boolean): TurnContentChange {
  if (change) {
    const overlap = foreign || change.before !== observed.before || change.after !== observed.after;
    return overlap ? { ...change, interleaved: true } : change;
  }
  return { ...observed,
    ...(observed.before !== observed.after ? { unverified: true } : {}),
    ...(foreign ? { interleaved: true } : {}) };
}
