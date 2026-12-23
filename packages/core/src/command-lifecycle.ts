/** Authenticated command identity. Undo may use a different run for the same owner. */
export type Actor = Readonly<{ scope: string; principal: string; run: string }>;
export type Target = Readonly<{ kind: string; id: string; version: string }>;
/** Metadata recorded beside a private inverse. The store marks unavailable entries
 * before projecting the same eligible entries it will apply on undo. */
export type CommandInverse = Readonly<{
  undoable?: boolean;
  /** Single line, up to 120 characters. Omit when undo does not move an item to Trash. */
  trashLabel?: string;
}>;

export type Preview = Readonly<{
  actor: Actor;
  operation: string;
  tool: string;
  definitionVersion: string;
  action: 'apply' | 'undo';
  inputJson: string;
  targets: readonly Target[];
  /** Only the names of items this undo would move to Trash, in undo order. */
  trashLabels?: readonly string[];
  expiresAtMs: number;
}>;
export type CommandCommit = { resultJson: string; receiptId?: string };

/** Host-owned transaction boundary. Inverse data stays in the host journal. */
export interface CommandJournal {
  prepare(p: Preview): Promise<Preview>;
  /** Project eligible records with undoTrashLabels. Never expose the stored inverse. */
  previewUndo(actor: Actor, operation: string, receiptId: string): Promise<Preview>;
  commit(approved: Preview): Promise<CommandCommit>;
}

export interface ReversibleCommand {
  definitionVersion: string;
  resolve(actor: Actor, inputJson: string): Promise<readonly Target[]>;
}
export type LifecycleTools = ReadonlyMap<string, ReversibleCommand>;

function invalidPreview(): never {
  // Validation errors cross dispatch boundaries, so exclude raw inputs and target identifiers.
  throw new TypeError('Invalid command preview.');
}

function validString(value: string): string {
  // RFC 8785 rejects unpaired surrogates, even when represented with JSON escapes.
  if (typeof value !== 'string' || /[\uD800-\uDFFF]/u.test(value)) invalidPreview();
  return value;
}

function serializeParsedJson(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(validString(value));
  // JSON.parse accepts numbers outside the finite IEEE 754 range.
  if (typeof value === 'number' && !Number.isFinite(value)) invalidPreview();
  // Sparse arrays otherwise serialize as missing members rather than rejecting the preview.
  if (Array.isArray(value)) return `[${Array.from(value, serializeParsedJson).join(',')}]`;
  if (value === null || typeof value !== 'object') return serializeJsonPrimitive(value);
  const prototype: unknown = Object.getPrototypeOf(value);
  // Host normalizers can return richer JavaScript objects with lossy JSON conversion.
  if (prototype !== null && prototype !== Object.prototype) invalidPreview();
  const record = value as Record<string, unknown>;
  // JCS sorts raw property names by UTF-16 code units before escaping them.
  const members = Object.keys(record).sort().map(key =>
    `${JSON.stringify(validString(key))}:${serializeParsedJson(record[key])}`);
  return `{${members.join(',')}}`;
}

function serializeJsonPrimitive(value: unknown): string {
  const encoded = JSON.stringify(value);
  // JSON.stringify drops undefined, functions and symbols. A binding must preserve every member.
  if (encoded === undefined) invalidPreview();
  return encoded;
}

/** Encode normalized JSON input without reordering integer keys through object enumeration. */
export function canonicalCommandInput(input: unknown): string {
  try {
    return serializeParsedJson(input);
  } catch {
    return invalidPreview();
  }
}

function parseCanonicalInput(inputJson: string): unknown {
  let value: unknown;
  try {
    value = JSON.parse(validString(inputJson));
    // Equality also rejects duplicate properties, alternate encodings and lossy number input.
    if (serializeParsedJson(value) !== inputJson) invalidPreview();
  } catch {
    // Native parser diagnostics can include fragments of private input.
    invalidPreview();
  }
  return value;
}

function validateUndoInput(value: unknown): void {
  const input = value as { receiptId?: unknown } | null;
  // The receipt is the sole undo input. The inverse is never part of a preview.
  if (typeof input?.receiptId !== 'string' || input.receiptId.length === 0 || Object.keys(input).length !== 1) {
    invalidPreview();
  }
}

function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function freezeTargets(targets: readonly Target[]): readonly Target[] {
  // An empty or sparse set cannot identify all writes the operator would approve.
  if (!Array.isArray(targets) || targets.length === 0) invalidPreview();
  const ordered = Array.from({ length: targets.length }, (_, index) => {
    const target = targets[index];
    // Missing elements must fail through the same caller-safe validation path.
    if (!target) invalidPreview();
    return Object.freeze({
      kind: validString(target.kind),
      id: validString(target.id),
      version: validString(target.version),
    });
  });
  ordered.sort((a, b) => compareText(a.kind, b.kind) || compareText(a.id, b.id));
  for (let index = 1; index < ordered.length; index++) {
    const previous = ordered[index - 1]!;
    const current = ordered[index]!;
    // Multiple versions of the same target are an ambiguous approval binding.
    if (previous.kind === current.kind && previous.id === current.id) invalidPreview();
  }
  return Object.freeze(ordered);
}

function suitableTrashLabel(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim()
    && !/[\p{Cc}\p{Zl}\p{Zp}\uD800-\uDFFF]/u.test(value) && Array.from(value).length <= 120;
}

function trashLabel(value: string): string {
  if (!suitableTrashLabel(value)) invalidPreview();
  return value;
}

/** Project only labels, never spread records that may carry private restoration data.
 * Supply records in undo order. Unmarked receipts retain the original preview shape.
 * @complexity O(n) in records and label text. */
export function undoTrashLabels(
  { inverses }: { inverses: readonly CommandInverse[] }, _options = {},
): Pick<Preview, 'trashLabels'> {
  const labels = inverses.flatMap(({ undoable, trashLabel: label }) => {
    if (undoable === false || label === undefined) return [];
    // Older receipts can contain unsuitable display names. The receipt still identifies the item.
    return [suitableTrashLabel(label) ? label : 'Item'];
  });
  return labels.length ? { trashLabels: Object.freeze(labels) } : {};
}

function snapshotTrashLabels({ action, trashLabels }: Preview): Pick<Preview, 'trashLabels'> {
  if (trashLabels === undefined) return {};
  if (action !== 'undo' || !Array.isArray(trashLabels)) invalidPreview();
  return { trashLabels: Object.freeze(Array.from(trashLabels, trashLabel)) };
}

/** Validate the canonical preview envelope and snapshot its approval binding.
 * The registered tool schema must validate input before preview construction.
 */
export function validateCommandPreview(preview: Preview): Preview {
  const { actor, operation, tool, definitionVersion, action, inputJson, targets, expiresAtMs } = preview;
  // Unexpected action or an unrepresentable deadline has no safe approval semantics.
  if ((action !== 'apply' && action !== 'undo') || !Number.isSafeInteger(expiresAtMs)) invalidPreview();
  const input = parseCanonicalInput(inputJson);
  // Apply input belongs to the registered schema. Undo always uses the shared receipt shape.
  if (action === 'undo') validateUndoInput(input);
  return Object.freeze({
    actor: Object.freeze({
      scope: validString(actor.scope),
      principal: validString(actor.principal),
      run: validString(actor.run),
    }),
    operation: validString(operation),
    tool: validString(tool),
    definitionVersion: validString(definitionVersion),
    action,
    inputJson,
    targets: freezeTargets(targets),
    ...snapshotTrashLabels(preview),
    expiresAtMs,
  });
}

export type InvocationKey = Readonly<{ actor: Actor; tool: string; invocationId: string }>;
export type InvocationRetirement = 'denied' | 'aborted' | 'expired';
export type InvocationState =
  | Readonly<{ state: 'pending'; binding: Preview; inputDigest: string }>
  | Readonly<{ state: 'committed'; result: Readonly<CommandCommit> }>
  | Readonly<{ state: 'retired'; reason: InvocationRetirement }>;

export class CommandInvocationError extends Error {
  constructor(
    readonly code: 'INVOCATION_CONFLICT' | 'INVOCATION_RETIRED' | 'INVOCATION_COMMITTED' | 'INVOCATION_MISSING',
    readonly reason?: InvocationRetirement,
  ) {
    super(reason === undefined ? code : `${code}: ${reason}`);
    this.name = 'CommandInvocationError';
  }
}

/** Read-only recovery and atomic transitions for authenticated invocation keys. */
export interface CommandInvocationJournal {
  get(key: InvocationKey): Promise<InvocationState | undefined>;
  putPending(key: InvocationKey, binding: Preview, inputDigest: string): Promise<Preview>;
  /** The host commit transaction must include this transition and all command writes. */
  markCommitted(key: InvocationKey, result: CommandCommit): Promise<void>;
  retire(key: InvocationKey, reason: InvocationRetirement): Promise<void>;
}

/** A host implements both interfaces over the same transaction boundary.
 * Commit rechecks the approved binding, policy, active run, versions and registered schemas.
 * It atomically stores the canonical result, receipt and audit outbox with the effects.
 * The outbox is dispatched through the host EventLog. Inverses stay in private storage.
 */
export type DurableCommandJournal = CommandJournal & CommandInvocationJournal;
