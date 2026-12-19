import type { DecodedSseFrame } from '@jini-ai/core/primitives';
import { BrokerRefusal } from './model-broker-errors.js';
import type { ProviderObservation, TokenEvidence } from './model-broker-types.js';
import { anthropicUsage, emptyEvidence, googleUsage, openAiUsage, updateAnthropicUsage, type AnthropicUsage } from './model-broker-usage.js';
import { record, type WireRecord } from './model-broker-validate.js';

type Observer = (frame: DecodedSseFrame) => ProviderObservation;

function invalidFrame(): never {
  throw new BrokerRefusal({ reason: 'stream' });
}

/** Upstream errors, including malformed JSON, never cross the credential boundary as received. */
function frameObject(frame: DecodedSseFrame): WireRecord | null {
  if (frame.event === 'error') return invalidFrame();
  if (frame.dataLines.length === 0) return null;
  const value = record(JSON.parse(frame.data) as unknown);
  if (!value || Object.hasOwn(value, 'error')) return invalidFrame();
  return value;
}

interface AnthropicState {
  started: boolean;
  finishing: boolean;
  ended: boolean;
  openBlock: number | null;
  nextBlock: number;
  usage: AnthropicUsage;
}

function observeBlock({ state, packet }: { state: AnthropicState; packet: WireRecord }): void {
  if (state.finishing) invalidFrame();
  if (packet.type === 'content_block_start') {
    if (state.openBlock !== null || packet.index !== state.nextBlock) invalidFrame();
    state.openBlock = state.nextBlock++;
    return;
  }
  if (state.openBlock === null || packet.index !== state.openBlock) invalidFrame();
  if (packet.type === 'content_block_stop') state.openBlock = null;
}

function startAnthropicMessage({ state, packet }: { state: AnthropicState; packet: WireRecord }): void {
  if (state.started || !record(packet.message)) invalidFrame();
  state.started = true;
  state.usage = updateAnthropicUsage({ prior: {}, next: record(record(packet.message)?.usage) ?? {} });
  // The initial output counter is not evidence of the total generated output.
  delete state.usage.output_tokens;
}

function updateAnthropicMessage({ state, packet }: { state: AnthropicState; packet: WireRecord }): void {
  if (state.openBlock !== null) invalidFrame();
  state.usage = updateAnthropicUsage({ prior: state.usage, next: record(packet.usage) ?? {} });
  state.finishing ||= nativeReason(record(packet.delta)?.stop_reason);
}

function observeAnthropicPacket({ state, packet }: { state: AnthropicState; packet: WireRecord }): void {
  switch (packet.type) {
    case 'message_start':
      startAnthropicMessage({ state, packet });
      return;
    case 'content_block_start':
    case 'content_block_delta':
    case 'content_block_stop':
      observeBlock({ state, packet });
      return;
    case 'message_delta':
      updateAnthropicMessage({ state, packet });
      return;
    case 'message_stop':
      if (!state.finishing) invalidFrame();
      state.ended = true;
  }
}

function validateAnthropicOrder({ frame, state, packet }: { frame: DecodedSseFrame; state: AnthropicState; packet: WireRecord }): void {
  if (frame.event !== null && frame.event !== packet.type) invalidFrame();
  if (typeof packet.type !== 'string' || packet.type === 'error') invalidFrame();
  if (packet.type === 'ping') return;
  if (state.ended || (!state.started && packet.type !== 'message_start')) invalidFrame();
}

export function observeAnthropic(): Observer {
  const state: AnthropicState = { started: false, finishing: false, ended: false, openBlock: null, nextBlock: 0, usage: {} };
  return frame => {
    const packet = frameObject(frame);
    if (packet) {
      validateAnthropicOrder({ frame, state, packet });
      observeAnthropicPacket({ state, packet });
    }
    return { finishing: state.finishing, ended: state.ended, usage: anthropicUsage(state.usage) };
  };
}

function nativeReason(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function singleChoice(raw: unknown): WireRecord | undefined {
  if (!Array.isArray(raw) || raw.length > 1) return invalidFrame();
  if (raw.length === 0) return undefined;
  const choice = record(raw[0]);
  if (!choice || (choice.index !== undefined && choice.index !== 0)) return invalidFrame();
  return choice;
}

const OPENAI_STOP_REASONS: ReadonlySet<string> = new Set(['stop', 'length', 'tool_calls', 'content_filter', 'function_call']);

function openAiFinished({ packet, finishing }: { packet: WireRecord; finishing: boolean }): boolean {
  const choice = singleChoice(packet.choices);
  if (!choice) return finishing;
  if (finishing) return invalidFrame();
  const reason = choice.finish_reason;
  if (reason == null) return false;
  if (!nativeReason(reason) || !OPENAI_STOP_REASONS.has(reason)) return invalidFrame();
  return true;
}

interface OpenAiState {
  finishing: boolean;
  ended: boolean;
  standardTier: boolean;
  usage: ProviderObservation['usage'];
}

function observeOpenAiPacket({ state, frame }: { state: OpenAiState; frame: DecodedSseFrame }): void {
  if (frame.data === '[DONE]') {
    if (!state.finishing || state.ended || frame.event === 'error') invalidFrame();
    state.ended = true;
    return;
  }
  const packet = frameObject(frame);
  if (!packet) return;
  if (state.ended) invalidFrame();
  state.finishing = openAiFinished({ packet, finishing: state.finishing });
  state.standardTier &&= standardOpenAiTier(packet.service_tier);
  // Only a usage snapshot at or after the native finish can be final evidence.
  if (state.finishing && packet.usage != null) state.usage = snapshotUsage({ value: packet.usage, convert: openAiUsage });
}

export function observeOpenAi(): Observer {
  const state: OpenAiState = { finishing: false, ended: false, standardTier: true, usage: emptyEvidence };
  return frame => {
    observeOpenAiPacket({ state, frame });
    const { finishing, ended, standardTier, usage } = state;
    return { finishing, ended, usage: standardTier ? usage : { ...usage, unpriceable: true } };
  };
}

function standardOpenAiTier(value: unknown): boolean {
  return value == null || value === 'default';
}

function snapshotUsage({ value, convert }: { value: unknown; convert: (usage: WireRecord) => ProviderObservation['usage'] }): ProviderObservation['usage'] {
  const snapshot = record(value);
  return snapshot ? convert(snapshot) : emptyEvidence;
}

function geminiFinished({ packet, ended }: { packet: WireRecord; ended: boolean }): boolean {
  const choice = packet.candidates === undefined ? undefined : singleChoice(packet.candidates);
  if (ended && choice) return invalidFrame();
  const reason = choice?.finishReason ?? record(packet.promptFeedback)?.blockReason;
  return ended || (nativeReason(reason) && !['FINISH_REASON_UNSPECIFIED', 'BLOCK_REASON_UNSPECIFIED'].includes(reason));
}

export function observeGoogle(): Observer {
  let ended = false;
  let usage = emptyEvidence;
  return frame => {
    const packet = frameObject(frame);
    if (packet) {
      ended = geminiFinished({ packet, ended });
      if (ended && Object.hasOwn(packet, 'usageMetadata')) usage = snapshotUsage({ value: packet.usageMetadata, convert: googleUsage });
    }
    // Gemini has no [DONE] trailer. A finish marker is necessary but EOF is authoritative.
    return { finishing: ended, ended, usage };
  };
}

/** Use final evidence after EOF, since some providers send usage after their finish marker. */
export function validatedUsage({ observation, requireUsageEvidence }: {
  observation: ProviderObservation; requireUsageEvidence: boolean | undefined;
}): TokenEvidence {
  if (!observation.ended) return invalidFrame();
  const usage = observation.usage;
  // Null counts or unsupported accounting must not pass a host's strict evidence requirement.
  if (requireUsageEvidence && (usage.inputTokens === null || usage.outputTokens === null || usage.unpriceable)) return invalidFrame();
  return usage;
}
