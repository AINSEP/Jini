import { createHash } from 'node:crypto';
import {
  canonicalCommandInput, CommandInvocationError, redactValue, validateCommandPreview,
  type Actor, type CommandCommit, type DurableCommandJournal, type InvocationKey,
  type InvocationRetirement, type InvocationState, type LifecycleTools, type Preview,
} from '@jini-ai/core';

export interface CommandLifecycleOptions {
  readonly tools: LifecycleTools;
  readonly journal: DurableCommandJournal;
  readonly nowMs: () => number;
  readonly ttlMs: number;
}

function digestInput(inputJson: string): string {
  return createHash('sha256').update(inputJson, 'utf8').digest('hex');
}

function retired(reason: InvocationRetirement): never {
  throw new CommandInvocationError('INVOCATION_RETIRED', reason);
}

function ready(state: InvocationState): Preview | Readonly<CommandCommit> {
  // A tombstone must never be treated as a new dispatch.
  if (state.state === 'retired') retired(state.reason);
  return state.state === 'pending' ? state.binding : state.result;
}

function readReceipt(inputJson: string): string {
  const input: unknown = JSON.parse(inputJson);
  const id = (input as { receiptId?: unknown } | null)?.receiptId;
  // Undo accepts only the opaque receipt. Inverse arguments stay in the transaction store.
  if (typeof id !== 'string' || id.length === 0 || Object.keys(input as object).length !== 1) {
    throw new TypeError('Invalid undo input.');
  }
  return id;
}

export function commandKey(actor: Actor, tool: string, invocationId: string): InvocationKey {
  return { actor: Object.freeze({ ...actor }), tool, invocationId };
}

function assertCommitBinding(state: InvocationState | undefined, binding: Preview): void {
  // A previous terminal transition wins. The host checks this again atomically with its writes.
  if (!state) throw new CommandInvocationError('INVOCATION_MISSING');
  if (state.state === 'committed') throw new CommandInvocationError('INVOCATION_COMMITTED');
  if (state.state === 'retired') retired(state.reason);
  if (canonicalCommandInput(state.binding) !== canonicalCommandInput(binding)) {
    throw new CommandInvocationError('INVOCATION_CONFLICT');
  }
}

function approvalRetirement(signal: AbortSignal, expiresAtMs: number, nowMs: number): InvocationRetirement | undefined {
  // Cancellation precedes commit even if the preview is still within its time window.
  if (signal.aborted) return 'aborted';
  return nowMs >= expiresAtMs ? 'expired' : undefined;
}

export function createCommandInvocation(deps: CommandLifecycleOptions) {
  const { tools, journal, nowMs, ttlMs } = deps;
  // A stable future deadline must be representable before creating any binding.
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) throw new RangeError('Command preview TTL must be positive.');

  function handles(tool: string): boolean {
    return tool === 'command.undo' || tools.has(tool);
  }

  async function draft(key: InvocationKey, inputJson: string): Promise<Preview> {
    const { actor, tool, invocationId } = key;
    const expiresAtMs = nowMs() + ttlMs;
    // Undo resolution belongs to the receipt store, which checks ownership and current access.
    if (tool === 'command.undo') {
      const undo = await journal.previewUndo(actor, invocationId, readReceipt(inputJson));
      const binding = validateCommandPreview(undo);
      // A host cannot substitute a different command, identity, or receipt into an approval.
      if (binding.action !== 'undo' || binding.inputJson !== inputJson || keyMismatch(key, binding) || binding.expiresAtMs > expiresAtMs) {
        throw new CommandInvocationError('INVOCATION_CONFLICT');
      }
      return binding;
    }
    const command = tools.get(tool);
    // Only reversible registrations can enter the transaction path.
    if (!command) throw new CommandInvocationError('INVOCATION_MISSING');
    const { definitionVersion } = command;
    const targets = await command.resolve(actor, inputJson);
    return validateCommandPreview({
      actor, tool, operation: invocationId, definitionVersion, action: 'apply', inputJson, targets, expiresAtMs,
    });
  }

  async function inspect(key: InvocationKey, state: InvocationState, inputDigest: string) {
    // A durable adapter may deserialize into mutable objects. Snapshot before awaiting approval.
    if (state.state !== 'pending') return ready(state);
    const binding = validateCommandPreview(state.binding);
    // Check retry arguments and expiry without resolving a new selection.
    if (state.inputDigest !== inputDigest || keyMismatch(key, binding)) {
      throw new CommandInvocationError('INVOCATION_CONFLICT');
    }
    if (nowMs() >= binding.expiresAtMs) {
      await journal.retire(key, 'expired');
      retired('expired');
    }
    return binding;
  }

  async function stage(key: InvocationKey, inputJson: string) {
    const existing = await journal.get(key);
    const inputDigest = digestInput(inputJson);
    // Recovery always consults the journal before invoking a resolver or undo lookup.
    if (existing) return inspect(key, existing, inputDigest);
    // A malformed or noncanonical public preview must never run target resolution.
    if (canonicalCommandInput(JSON.parse(inputJson)) !== inputJson) throw new TypeError('Invalid command input.');
    const binding = await draft(key, inputJson);
    await journal.putPending(key, binding, inputDigest);
    const stored = await journal.get(key);
    // Another process can commit or retire between insertion and this read.
    if (!stored) throw new CommandInvocationError('INVOCATION_MISSING');
    return inspect(key, stored, inputDigest);
  }

  async function commit(key: InvocationKey, binding: Preview, signal: AbortSignal) {
    assertCommitBinding(await journal.get(key), binding);
    const reason = approvalRetirement(signal, binding.expiresAtMs, nowMs());
    // Retire before returning the refusal so a new process cannot resume the old binding.
    if (reason) {
      await journal.retire(key, reason);
      retired(reason);
    }
    try {
      return await journal.commit(binding);
    } catch (error) {
      // An explicit drift refusal requires a fresh invocation. Ambiguous failures remain recoverable.
      if (error instanceof CommandInvocationError && error.code === 'INVOCATION_CONFLICT') {
        await journal.retire(key, 'aborted');
      }
      throw error;
    }
  }

  async function retireIfPending(key: InvocationKey, reason: InvocationRetirement): Promise<void> {
    try {
      const state = await journal.get(key);
      // An early refusal may concern an invocation that never reached preview creation.
      if (state?.state === 'pending') await journal.retire(key, reason);
    } catch (error) {
      // If a concurrent commit won the CAS, preserve its result and the local refusal.
      if (error instanceof CommandInvocationError && error.code === 'INVOCATION_COMMITTED') return;
      throw new Error('Command journal operation failed.');
    }
  }

  return { handles, stage, commit, retire: journal.retire.bind(journal), retireIfPending, nowMs };
}

function keyMismatch(key: InvocationKey, binding: Preview): boolean {
  return canonicalCommandInput(key) !== canonicalCommandInput(commandKey(binding.actor, binding.tool, binding.operation));
}

async function requirePreview(staged: ReturnType<ReturnType<typeof createCommandInvocation>['stage']>): Promise<Preview> {
  const result = await staged;
  // Preview-only callers cannot reinterpret an already executed command as a new approval.
  if (!('action' in result)) throw new CommandInvocationError('INVOCATION_COMMITTED');
  return result;
}

export function createCommandLifecycle(deps: CommandLifecycleOptions) {
  const { stage } = createCommandInvocation(deps);
  return {
    preview(actor: Actor, tool: string, operation: string, inputJson: string): Promise<Preview> {
      return requirePreview(stage(commandKey(actor, tool, operation), inputJson));
    },
    undo(actor: Actor, operation: string, receiptId: string): Promise<Preview> {
      return requirePreview(stage(commandKey(actor, 'command.undo', operation), canonicalCommandInput({ receiptId })));
    },
  };
}

export function commandApproval(binding: Preview, normalized: unknown = JSON.parse(binding.inputJson)) {
  const { action, tool, targets } = binding;
  const facts = targets.map(({ kind, id, version }) => ({
    label: kind,
    value: `${id} (version ${version})`,
  }));
  // A redacted target identifier would make the approval ambiguous.
  if (targets.some(({ kind, id, version }) => [kind, id, version].some(value => redactValue({ value }) !== value))
      || facts.some(({ value }) => redactValue({ value }) !== value)) {
    throw new TypeError('Command targets cannot be represented in an approval.');
  }
  for (const label of binding.trashLabels ?? []) {
    const value = redactValue({ value: label });
    facts.push({ label: 'Moves to Trash', value: typeof value === 'string' ? value : 'Item' });
  }
  return {
    input: redactValue({ value: normalized }),
    presentation: {
      toolId: tool,
      title: action === 'undo' ? 'Undo command' : tool,
      summary: `${action} ${tool} on ${targets.length} target(s)`,
      facts,
    },
  };
}
