/**
 * @module session-native-tools
 * Mirrors an ACP agent's own file and shell tool calls into `tool_use`/`tool_result` events, so they
 * are shown in the chat and saved with it. Host (MCP) tools report kind `other` or none and are left
 * out: the delegated bridge already records them. A definition can read its CLI's own frames where the
 * kind would record them wrongly, such as a host tool call reported as a shell command.
 */
import { redactSecrets, redactValue } from '@jini-ai/core/redaction';
import { capToolEventText } from '../../json-event-stream-shared.js';
import type { AcpToolFrameReading } from '@jini-ai/core/contracts/agents';
import { isAcpCompletedStatus, isAcpTerminalFailureStatus } from './updates.js';
import type { AcpSessionEffects, AcpSessionState } from './session-types.js';
import type { UnknownRecord } from './types.js';

/** The card name for each ACP tool kind that is a built-in file, shell or web tool. */
const TOOL_NAMES: Readonly<Record<string, string>> = {
  read: 'Read', edit: 'Edit', delete: 'Delete', move: 'Move', search: 'Grep', execute: 'Bash', fetch: 'WebFetch',
};

/** The kinds that change files. Their result counts as output; a lookup or command with no reply does not. */
const CHANGE_NAMES: ReadonlySet<string> = new Set(['Write', 'Edit', 'Delete', 'Move']);

export interface AcpNativeToolCall {
  name: string;
  rawInput: UnknownRecord;
  path: string | undefined;
  title: string | undefined;
  output: string;
  started: boolean;
  done: boolean;
  /** Replaces what would be derived from the fields above, see `AcpToolFrameReading`. */
  reading?: AcpToolFrameReading;
}

const REFUSED_MESSAGE = "Not run. The agent asked for approval to use this tool, and a one-shot run can't give it. Ask for a way that needs no approval, or do this step yourself.";

const record = (value: unknown): UnknownRecord =>
  (value && typeof value === 'object' && !Array.isArray(value) ? value as UnknownRecord : {});
const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

function blockText(block: unknown): string {
  const entry = record(block);
  if (entry.type === 'diff') return `${String(entry.path)}\n${String(entry.newText ?? '')}`;
  return text(record(entry.content).text) ?? '';
}

function outputOf(update: UnknownRecord): string {
  const blocks = Array.isArray(update.content) ? update.content.map(blockText).filter(Boolean) : [];
  if (blocks.length > 0) return blocks.join('\n');
  const raw = update.rawOutput;
  if (raw === undefined || raw === null) return '';
  return typeof raw === 'string' ? raw : JSON.stringify(raw);
}

/** Keeps the latest value of each field: ACP sends them spread across frames. */
function collect({ call, update, reading }: { call: AcpNativeToolCall; update: UnknownRecord; reading: AcpToolFrameReading | undefined }): void {
  if (reading) {
    call.name = reading.name;
    call.reading = reading;
  }
  const rawInput = record(update.rawInput);
  if (Object.keys(rawInput).length > 0) call.rawInput = rawInput;
  const locations = Array.isArray(update.locations) ? update.locations : [];
  call.path = text(record(locations[0]).path) ?? call.path;
  call.title = text(update.title) ?? call.title;
  call.output = outputOf(update) || call.output;
}

function derivedInput(call: AcpNativeToolCall): UnknownRecord {
  const path = call.path ? { file_path: call.path } : {};
  const input = { ...path, ...call.rawInput };
  return Object.keys(input).length > 0 ? input : { description: call.title ?? '' };
}

function inputOf(call: AcpNativeToolCall): unknown {
  return redactValue({ value: call.reading?.input ?? derivedInput(call) }, { redactPii: false });
}

function resultContent(call: AcpNativeToolCall): string {
  // Redact before cutting, so a secret split by the cap cannot slip past the patterns.
  return capToolEventText({ text: redactSecrets({ input: call.output }, { redactPii: false }) });
}

function tracked({ state, toolCallId, name }: { state: AcpSessionState; toolCallId: string; name: string | undefined }): AcpNativeToolCall | undefined {
  const known = state.acpNativeToolCalls.get(toolCallId);
  if (known) return known;
  if (!name) return;
  const call = newCall(name);
  state.acpNativeToolCalls.set(toolCallId, call);
  return call;
}

function newCall(name: string): AcpNativeToolCall {
  return { name, rawInput: {}, path: undefined, title: undefined, output: '', started: false, done: false };
}

/** Shown as soon as its input is known, so a long command is visible while it runs. */
function announce({ call, effects, id, terminal }: { call: AcpNativeToolCall; effects: AcpSessionEffects; id: string; terminal: boolean }): void {
  if (call.started || !(terminal || call.path || Object.keys(call.rawInput).length > 0)) return;
  call.started = true;
  const input = inputOf(call);
  // The host saves no row for a call that never reached it, so this card stays unless that row exists.
  const name = call.reading?.hostToolName;
  const fold = name ? { bridgeCall: { name, input, buffered: true } } : {};
  effects.send({ event: 'agent', payload: { type: 'tool_use', id, name: call.name, input, ...fold } });
}

const nameOf = ({ reading, update }: { reading: AcpToolFrameReading | undefined; update: UnknownRecord }): string | undefined =>
  reading?.name ?? TOOL_NAMES[String(update.kind)];

/** The call this frame is about. Nothing when it is recorded elsewhere or already closed. */
function openCall({ state, update, toolCallId, reading }: {
  state: AcpSessionState; update: UnknownRecord; toolCallId: string; reading: AcpToolFrameReading | undefined;
}): AcpNativeToolCall | undefined {
  // Artifact writes have their own mirror.
  if (state.acpArtifactRunEventState.has(toolCallId)) return;
  const call = tracked({ state, toolCallId, name: nameOf({ reading, update }) });
  return call?.done ? undefined : call;
}

/** Takes a call over from the artifact mirror. False when that mirror has already shown it. */
function takeFromArtifacts({ state, id }: { state: AcpSessionState; id: string }): boolean {
  const artifact = state.acpArtifactRunEventState.get(id);
  if (artifact?.emitted) return false;
  if (artifact) artifact.emitted = true;
  return true;
}

export function mirrorNativeToolEvent({ state, effects, update, toolCallId }: {
  state: AcpSessionState;
  effects: AcpSessionEffects;
  update: UnknownRecord;
  toolCallId: string | null;
}, { reading }: { reading?: AcpToolFrameReading | undefined } = {}): void {
  if (!toolCallId) return;
  const call = openCall({ state, update, toolCallId, reading });
  if (!call) return;
  collect({ call, update, reading });
  const failed = isAcpTerminalFailureStatus({ update });
  const terminal = failed || isAcpCompletedStatus({ update });
  if (call.reading?.quietUnlessFailed && !failed) {
    call.done = terminal;
    return;
  }
  announce({ call, effects, id: toolCallId, terminal });
  if (!terminal) return;
  call.done = true;
  effects.send({ event: 'agent', payload: { type: 'tool_result', toolUseId: toolCallId, content: resultContent(call), isError: failed } });
  if (CHANGE_NAMES.has(call.name)) state.emittedConcreteToolEvent = true;
}

/** Shows a call the run's policy refused, of any kind: otherwise it just vanishes from the chat.
 * The call is closed here, so later frames for it add nothing. */
export function showRefusedToolCall({ state, effects, toolCall, fallbackId }: {
  state: AcpSessionState;
  effects: Pick<AcpSessionEffects, 'send' | 'readToolFrame'>;
  toolCall: UnknownRecord | null;
  fallbackId: string;
}, _optional: Record<string, never> = {}): void {
  const update = record(toolCall);
  const id = text(update.toolCallId) ?? fallbackId;
  // A refused call never ran, so it is shown even when a reading would otherwise keep it quiet.
  const reading = effects.readToolFrame?.(update);
  const call = state.acpNativeToolCalls.get(id) ?? newCall(nameOf({ reading, update }) ?? 'Tool');
  if (call.done || !takeFromArtifacts({ state, id })) return;
  collect({ call, update, reading });
  state.acpNativeToolCalls.set(id, call);
  if (!call.started) effects.send({ event: 'agent', payload: { type: 'tool_use', id, name: call.name, input: inputOf(call) } });
  call.started = true;
  call.done = true;
  effects.send({ event: 'agent', payload: { type: 'tool_result', toolUseId: id, content: REFUSED_MESSAGE, isError: true } });
}
