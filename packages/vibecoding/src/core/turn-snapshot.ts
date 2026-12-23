import { createTurnChangeReceipt, type TurnChangeReceipt, type TurnContentChange } from './turn-change-receipts.js';

import { afterContent, beforeContent, captureBinaryContent, contentChange, sameTurnContent,
  type TurnBinaryContent } from './turn-content.js';

export type TurnSnapshot =
  | { complete: true; files: ReadonlyMap<string, string>; binaries?: ReadonlyMap<string, TurnBinaryContent> }
  | { complete: false; reason: 'limit' | 'invalid' | 'read' };

type SignalOptions = { signal?: AbortSignal };
type CaptureOptions = SignalOptions & { includeBinary?: boolean };
type Entry = { id: string; maxBytes: number; binary?: true };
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

function validEntry(id: string, maxBytes: number, seen: ReadonlySet<string>) {
  return typeof id === 'string' && id.length > 0 && !seen.has(id) && validLimit(maxBytes);
}

async function storeFile({ files, binaries, id, data, binary, includeBinary }: {
  files: Map<string, string>; binaries: Map<string, TurnBinaryContent>; id: string;
  data: Uint8Array; binary: true | undefined; includeBinary: boolean | undefined;
}): Promise<boolean> {
  const text = binary ? undefined : decode(data);
  if (text !== undefined) files.set(id, text);
  else if (includeBinary) binaries.set(id, await captureBinaryContent(data));
  else return false;
  return true;
}

async function collect(source: Source, options: SignalOptions, includeBinary: boolean | undefined): Promise<TurnSnapshot> {
  const files = new Map<string, string>();
  const binaries = new Map<string, TurnBinaryContent>();
  const seen = new Set<string>();
  let remaining = source.maxTreeBytes;
  for await (const { id, maxBytes, binary } of source.list(options)) {
    options.signal?.throwIfAborted();
    if (seen.size >= source.maxFiles) return { complete: false, reason: 'limit' };
    if (!validEntry(id, maxBytes, seen)) return { complete: false, reason: 'invalid' };
    const cap = Math.min(remaining, maxBytes);
    const data = await source.read({ ...options, id, maxBytes: cap });
    options.signal?.throwIfAborted();
    if (data.byteLength > cap) return { complete: false, reason: 'limit' };
    if (!await storeFile({ files, binaries, id, data, binary, includeBinary })) return { complete: false, reason: 'invalid' };
    seen.add(id);
    remaining -= data.byteLength;
  }
  return { complete: true, files, ...(binaries.size && { binaries }) };
}

/** The host holds a stable generation and authorizes every listed ID and bounded read.
 * With includeBinary, known binary entries can set binary: true to skip UTF-8 decoding.
 */
export async function captureTurnSnapshot(source: Source, { includeBinary, ...options }: CaptureOptions = {}): Promise<TurnSnapshot> {
  options.signal?.throwIfAborted();
  if (!validLimit(source.maxTreeBytes) || !validLimit(source.maxFiles)) return { complete: false, reason: 'invalid' };
  try {
    return await collect(source, options, includeBinary);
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
  for (const change of attributed) {
    const before = beforeContent(change);
    if (!endpoints.has(change.id)) endpoints.set(change.id, contentChange(change.id, before, before));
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

  const ids = new Set([...snapshotPaths(before), ...snapshotPaths(after), ...owned.keys(), ...foreignIds]);
  const changes: TurnContentChange[] = [];
  for (const id of ids) {
    const start = before.binaries?.get(id) ?? before.files.get(id) ?? null;
    const end = after.binaries?.get(id) ?? after.files.get(id) ?? null;
    changes.push(reconcile(contentChange(id, start, end), owned.get(id), foreignIds.has(id)));
  }
  return createTurnChangeReceipt({ turnId, changes });
}

function snapshotPaths(snapshot: Extract<TurnSnapshot, { complete: true }>) {
  return [...snapshot.files.keys(), ...(snapshot.binaries?.keys() ?? [])];
}

function reconcile(observed: TurnContentChange, change: TurnContentChange | undefined, foreign: boolean): TurnContentChange {
  if (change) {
    const overlap = foreign || !sameTurnContent(beforeContent(change), beforeContent(observed))
      || !sameTurnContent(afterContent(change), afterContent(observed));
    return overlap ? { ...change, interleaved: true } : change;
  }
  return { ...observed,
    ...(!sameTurnContent(beforeContent(observed), afterContent(observed)) ? { unverified: true } : {}),
    ...(foreign ? { interleaved: true } : {}) };
}
