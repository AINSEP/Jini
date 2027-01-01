import { isOpenCodeAgent } from '@jini-ai/core/contracts/agents';
import { asObject } from './json.js';
import { ACP_AUTH_REQUIRED_ERROR_CODE, unsupportedAcpProtocolVersionMessage } from './constants.js';
import { accountFailureDetails } from './account-failure.js';
import type { UnknownRecord } from './types.js';
import { rpcErrorData, rpcErrorRetryable, promotedOpenCodeSessionErrorPayload, formatUsage } from './rpc.js';
import { findEffortConfigOption, findModelConfigOption, currentModelFromSessionResult } from './models.js';
import { buildAcpSessionNewParams } from './session-params.js';
import { cliTurnLimitVerdict } from '../../turn-limit.js';
import { type AcpSessionState, type AcpSessionEffects } from './session-types.js';

function warnUnsupportedModel({ state, effects }: { state: AcpSessionState; effects: AcpSessionEffects }): void {
  if (state.durableSessionId && effects.shouldWarnUnsupportedModel?.(state.durableSessionId) === false) return;
  effects.send({ event: 'agent', payload: { type: 'status', label: 'model_selection_unapplied', detail: 'This agent does not support changing models. Using its default model.' } });
}

/** `typeof value === 'string' ? value : null` as a named predicate — too trivial to export on its own. */
function asOptionalString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/**
 * Handles a JSON-RPC error frame from the agent.
 *
 * -32603 unexpected-id errors are cleanup noise. A missing model control
 * is non-fatal, but a refusal of a specific model is still reported as an error when the agent
 * advertised a model configuration option. Legacy model refusals can fall back to the running session model.
 */
export function handleRpcError({
  state,
  effects,
  obj,
  error,
  rpcErr,
}: {
  state: AcpSessionState;
  effects: AcpSessionEffects;
  obj: UnknownRecord;
  error: UnknownRecord | null;
  rpcErr: string;
}, _optional: Record<string, never> = {}): void {
  if (isUnexpectedInternalError({ state, obj, error })) {
    return;
  }
  if (reportMissingOffer(state, effects, obj, rpcErr)) return;
  const details = rpcErrorData({ raw: obj });
  const promoted = promotedOpenCodeSessionErrorPayload({ data: details, fallbackMessage: rpcErr });
  if (promoted) { effects.failWithPayload(promoted); return; }
  // Model controls use the authentication code even when the message is simply a sign-in request.
  // Other phases also have peers that reuse that server-error number for unrelated failures.
  if (error?.code === ACP_AUTH_REQUIRED_ERROR_CODE && authenticationReply(state, obj, rpcErr)) {
    failAuthRequired({ effects, rpcErr });
    return;
  }
  if (isRejectedModelReply({ state, obj, effects }) && handleModelRefusal({ state, effects, error, rpcErr })) return;
  failWithRpcError({ effects, details, rpcErr });
}

function handleModelRefusal({ state, effects, error, rpcErr }: {
  state: AcpSessionState; effects: AcpSessionEffects; error: UnknownRecord | null; rpcErr: string;
}): boolean {
  if (error?.code === -32601) {
    continueAfterModelRefusal({ state, effects, unsupported: true });
    return true;
  }
  const refused = isModelRefusal(rpcErr);
  if (state.modelConfigId === null) {
    if (!refused || !namesRequestedModel(rpcErr, effects.model)) return false;
    continueAfterModelRefusal({ state, effects, unsupported: false });
    return true;
  }
  if (error?.code !== -32001 && !(refused && /\bmodel\b/i.test(rpcErr))) return false;
  effects.fail(`This agent did not accept the model "${effects.model}". Pick a model from its list and retry. (${rpcErr})`, {
    details: { kind: 'model_unsupported', model: effects.model }, retryable: false,
  });
  return true;
}

function isModelRefusal(message: string): boolean {
  if (/\b(?:unknown|invalid|unsupported|unavailable|unrecognized|no such) model\b/i.test(message)) return true;
  return /\bmodel(?:\s+["']?[^\s"'(),;]+["']?)?\s+(?:was rejected|was refused|is invalid|is unavailable|not found|not available|not supported)\b/i.test(message);
}

const REFUSED_MODEL_NAME = /"[^"\r\n]+"|'[^'\r\n]+'|`[^`\r\n]+`|[^\s"'`(),;!?]+/;
/** "model", "model:", "model id" and the like, up to where the name starts. */
const BEFORE_MODEL_NAME = /model(?:\s*:\s*|\s+)(?:(?:id|name|model)\s*:?\s+)?/;
const NAMED_MODEL_REFUSALS = [
  new RegExp('\\b(?:unknown|invalid|unsupported|unavailable|unrecognized|no such) ' + BEFORE_MODEL_NAME.source + '(' + REFUSED_MODEL_NAME.source + ')', 'gi'),
  new RegExp('\\b' + BEFORE_MODEL_NAME.source + '(' + REFUSED_MODEL_NAME.source + ')\\s+(?:was rejected|was refused|is invalid|is unavailable|not found|not available|not supported)\\b', 'gi'),
] as const;

/** A legacy RPC often returns a generic error; a different model or a substring is not a refusal of this one. */
function namesRequestedModel(message: string, model: string | null | undefined): boolean {
  if (!model) return false;
  // Only names in a refusal count. A suggestion elsewhere in the message can mention any model.
  const matches = NAMED_MODEL_REFUSALS.flatMap(pattern => [...message.matchAll(pattern)]);
  return matches.length > 0 && matches.every(match => isSameModel(match[1] ?? '', model));
}

function isSameModel(captured: string, model: string): boolean {
  const name = captured.replace(/^["'`]|["'`]$/g, '');
  // The exact name is tried first, because a model name may itself hold dots and colons.
  return name === model || name.replace(/[.:]+$/, '') === model;
}

function continueAfterModelRefusal({ state, effects, unsupported }: { state: AcpSessionState; effects: AcpSessionEffects; unsupported: boolean }): void {
  state.setModelRequestId = null;
  if (isOpenCodeAgent(effects.agentId)) return effects.fail('OpenCode did not accept the selected model. Pick a model to continue.');
  if (unsupported) warnUnsupportedModel({ state, effects });
  else effects.send({ event: 'agent', payload: { type: 'status', label: 'model_selection_unapplied',
    detail: 'The agent did not apply the chosen model. Continuing with its current model.' } });
  if (state.activeModel) effects.send({ event: 'agent', payload: { type: 'status', label: 'model', model: state.activeModel } });
  sendEffortOrPrompt({ state, effects });
}

function isUnexpectedInternalError({ state, obj, error }: {
  state: AcpSessionState; obj: UnknownRecord; error: UnknownRecord | null;
}, _optional: Record<string, never> = {}): boolean {
  return error?.code === -32603 && obj.id !== state.expectedId;
}

function isRejectedModelReply({ state, obj, effects }: {
  state: AcpSessionState; obj: UnknownRecord; effects: AcpSessionEffects;
}, _optional: Record<string, never> = {}): boolean {
  return awaitingModelSelectionReply({ state, obj }) && !!effects.model && effects.model !== 'default';
}

function failAuthRequired({ effects, rpcErr }: { effects: AcpSessionEffects; rpcErr: string }): void {
  const message = `This agent is not signed in. Sign in to its command-line tool on this computer, then retry. (${rpcErr})`;
  effects.failWithPayload({ message, error: { code: 'AUTH_REQUIRED', message, retryable: false,
    details: accountFailureDetails({ failure: { code: 'AUTH_REQUIRED', message, action: 'sign_in' } }) } });
}

function awaitingModelSelectionReply({ state, obj }: { state: AcpSessionState; obj: UnknownRecord }): boolean {
  return state.setModelRequestId !== null && obj.id === state.setModelRequestId && state.promptRequestId === null;
}

/** Fails the run for a real RPC error, promoting a known session error payload when present
 * and carrying the RPC `data` details and retryability. The caller handles the promotion
 * before handing the remaining cases to this fallback. */
function failWithRpcError({
  effects,
  details,
  rpcErr,
}: {
  effects: AcpSessionEffects;
  details: unknown;
  rpcErr: string;
}): void {
  const retryable = rpcErrorRetryable({ data: details });
  effects.fail(rpcErr, {
    details,
    ...(retryable === undefined ? {} : { retryable }),
  });
}

/** Prefer no-replay resume when advertised; older peers still use load. */
function sessionRestoreMethod({ capabilities }: { capabilities: UnknownRecord | null }): 'session/resume' | 'session/load' | null {
  const sessions = asObject({ value: capabilities?.sessionCapabilities });
  if (asObject({ value: sessions?.resume })) return 'session/resume';
  return capabilities?.loadSession === true ? 'session/load' : null;
}

function prepareSessionRestore({ state, effects, restoreMethod }: {
  state: AcpSessionState; effects: AcpSessionEffects; restoreMethod: ReturnType<typeof sessionRestoreMethod>;
}): boolean {
  if (!state.resumeSessionId || restoreMethod) return true;
  if (!effects.coldStartContext?.trim()) {
    effects.fail('This agent cannot reopen the saved session. Earlier conversation history is needed to start a new session.', {
      details: { reason: 'load_session_unsupported' },
    });
    return false;
  }
  state.fallbackPrompt = effects.coldStartContext;
  state.resumeSessionId = null;
  effects.send({ event: 'agent', payload: { type: 'status', label: 'warning',
    detail: 'This agent cannot reopen the saved session. Starting a new session.' } });
  return true;
}

/** Handles the `initialize` ack: restores an advertised session or creates a fresh one. */
export function handleInitializeAck({ state, effects, result }: { state: AcpSessionState; effects: AcpSessionEffects; result: UnknownRecord }, _optional: Record<string, never> = {}): void {
  const message = unsupportedAcpProtocolVersionMessage({ protocolVersion: result.protocolVersion });
  if (message) {
    effects.fail(message);
    return;
  }
  state.agentCapabilities = asObject({ value: result.agentCapabilities });
  const restoreMethod = sessionRestoreMethod({ capabilities: state.agentCapabilities });
  if (!prepareSessionRestore({ state, effects, restoreMethod })) return;
  if (!effects.shouldWarnMcpServer) warnLeftOutMcpServers({ state, effects });
  const mcpServers = compatibleMcpServers({ state, effects });
  const params = buildAcpSessionNewParams({ cwd: effects.effectiveCwd }, { mcpServers, envFormat: effects.envFormat });
  const method = state.resumeSessionId && restoreMethod ? restoreMethod : 'session/new';
  // Resume the prior upstream session instead of creating a fresh one when the handshake approved reopening it.
  state.expectedId = state.nextId;
  effects.writeRpc(state.nextId, method, method === 'session/new' ? params : { ...params, sessionId: state.resumeSessionId }, method);
  state.nextId += 1;
}

/** ACP requires stdio support. HTTP and SSE must be offered by the agent during initialize. */
function compatibleMcpServers({ state, effects }: { state: AcpSessionState; effects: AcpSessionEffects }) {
  const transports = asObject({ value: state.agentCapabilities?.mcpCapabilities });
  return (effects.mcpServers ?? []).filter((server) => {
    if (server?.type === 'http' || server?.type === 'sse') {
      return transports?.[server.type] === true && typeof server.url === 'string' && server.url.length > 0;
    }
    return server?.type === undefined || server.type === 'stdio';
  });
}

/** A dropped server is otherwise invisible. Names only: a URL or a header can carry a credential. */
function warnLeftOutMcpServers({ state, effects }: { state: AcpSessionState; effects: AcpSessionEffects }): void {
  const transports = asObject({ value: state.agentCapabilities?.mcpCapabilities });
  const names = new Set<string>();
  for (const server of effects.mcpServers ?? []) {
    if (!isUnavailableServer(server, transports)) continue;
    const name = asOptionalString(server.name) ?? 'unnamed';
    if (state.durableSessionId && effects.shouldWarnMcpServer?.(state.durableSessionId, name, true) === false) continue;
    names.add(`"${name}"`);
  }
  if (names.size === 0) return;
  const detail = `This agent cannot connect to these tool servers, so their tools are not available in this chat: ${[...names].join(', ')}.`;
  effects.send({ event: 'agent', payload: { type: 'status', label: 'mcp_server_unavailable', detail } });
}

function isUnavailableServer(server: NonNullable<AcpSessionEffects['mcpServers']>[number], transports: UnknownRecord | null): boolean {
  return (server?.type === 'http' || server?.type === 'sse') && transports?.[server.type] !== true;
}

/** Update the durable warning state only once the upstream session has acknowledged its tool servers. */
function reportSessionToolServers({ state, effects }: { state: AcpSessionState; effects: AcpSessionEffects }): void {
  const { durableSessionId } = state;
  const { shouldWarnMcpServer } = effects;
  if (!durableSessionId || !shouldWarnMcpServer) return;
  for (const server of compatibleMcpServers({ state, effects })) {
    shouldWarnMcpServer(durableSessionId, asOptionalString(server.name) ?? 'unnamed', false);
  }
  warnLeftOutMcpServers({ state, effects });
}

/** Sends an advertised model selection request if needed. Returns true while the reply is pending. */
export function triggerSetModelIfNeeded({
  state,
  effects,
}: {
  state: AcpSessionState;
  effects: AcpSessionEffects;
}, { legacyModelsAdvertised = false }: { legacyModelsAdvertised?: boolean } = {}): boolean {
  if (!state.sessionId || !effects.model || effects.model === 'default') return false;
  if (state.activeModel === effects.model) return false;
  if (!state.modelConfigId && !legacyModelsAdvertised) {
    return unsupportedSelection(state, effects);
  }
  state.setModelRequestId = state.nextId;
  state.expectedId = state.nextId;
  if (state.modelConfigId) {
    effects.writeRpc(state.nextId, 'session/set_config_option', {
      sessionId: state.sessionId, configId: state.modelConfigId, value: effects.model,
    }, 'session/set_config_option');
  } else {
    effects.writeRpc(state.nextId, 'session/set_model', {
      sessionId: state.sessionId, modelId: effects.model,
    }, 'session/set_model');
  }
  state.nextId += 1;
  return true;
}

/** Records handshake identity, retaining the requested handle on an ID-free load ack.
 * Mutates only the two session handles; performs no I/O.
 * @complexity O(1) time and space.
 */
function recordSessionIdentity({ state, result }: {
  state: AcpSessionState;
  result: UnknownRecord;
}): void {
  // ACP load responses need not repeat the handle supplied in the request.
  state.sessionId = asOptionalString(result.sessionId) ?? state.resumeSessionId;
  // The durable handle for resuming this session on the next turn.
  state.durableSessionId = asOptionalString(result.openCodeSessionId) ?? state.sessionId;
}

function sendEffortOrPrompt({ state, effects }: { state: AcpSessionState; effects: AcpSessionEffects }): void {
  const effort = effects.effort;
  if (!effort) { effects.sendPrompt(); return; }
  const option = findEffortConfigOption({ configOptions: state.configOptions });
  const offered = option?.values ?? [];
  if (!option || !offered.includes(effort)) {
    effects.fail(`This agent does not offer the reasoning effort "${effort}". It offers: ${offered.join(', ') || 'none'}. Pick one of those and retry.`, {
      details: { kind: 'effort_unsupported', effort, offered }, retryable: false,
    });
    return;
  }
  state.effortRequestId = state.nextId;
  state.expectedId = state.nextId;
  effects.writeRpc(state.nextId, 'session/set_config_option', {
    sessionId: state.sessionId, configId: option.configId, value: effort,
  }, 'session/set_config_option');
  state.nextId += 1;
}

/** Handles the `session/new` (or `session/load`) ack: records the session id, model config, and either triggers a model switch or sends the prompt. */
export function handleSessionNewAck({
  state,
  effects,
  result,
  rawLine,
}: {
  state: AcpSessionState;
  effects: AcpSessionEffects;
  result: UnknownRecord;
  rawLine: string;
}, _optional: Record<string, never> = {}): void {
  recordSessionIdentity({ state, result });
  reportSessionToolServers({ state, effects });
  // session/new acknowledged with a session id = handshake done.
  // Invoke the optional callback here instead of relocating its complexity score to a one-line wrapper.
  if (state.sessionId) effects.onSessionInit?.();
  // findModelConfigOption returns null or a parsed config with a required string id.
  const modelConfig = findModelConfigOption({ configOptions: result.configOptions });
  state.modelConfigId = modelConfigIdOrNull({ modelConfig });
  state.activeModel = currentModelFromSessionResult({ result });
  state.configOptions = result.configOptions;
  if (!state.sessionId) {
    effects.fail(`invalid session/new response: ${rawLine}`);
    return;
  }
  const availableModels = asObject({ value: result.models })?.availableModels;
  if (triggerSetModelIfNeeded({ state, effects }, { legacyModelsAdvertised: Array.isArray(availableModels) && availableModels.length > 0 })) return;
  if (state.activeModel) effects.send({ event: 'agent', payload: { type: 'status', label: 'model', model: state.activeModel } });
  sendEffortOrPrompt({ state, effects });
}

function modelConfigIdOrNull({ modelConfig }: { modelConfig: ReturnType<typeof findModelConfigOption> }, _optional: Record<string, never> = {}): string | null { return modelConfig ? modelConfig.configId : null; }

// Distinguish activity without visible output from an unavailable model.
export function reportedPromptActivity(outputTokens: unknown, emittedToolCall: boolean, emittedTextChunk: boolean): boolean {
  const hadCompletionTokens = typeof outputTokens === 'number' && outputTokens > 0;
  return hadCompletionTokens || emittedToolCall || emittedTextChunk;
}

/** Handles the `session/prompt` ack: fails a turn that reported model activity but produced no visible output, otherwise flushes and finishes cleanly. */
export function handlePromptResult({
  state,
  effects,
  result,
}: {
  state: AcpSessionState;
  effects: AcpSessionEffects;
  result: UnknownRecord;
}, _optional: Record<string, never> = {}): void {
  // A capped turn can legitimately end before any visible output. Preserve the
  // explicit stop reason before inferring model failures from missing output.
  const turnLimit = cliTurnLimitVerdict({ stopReason: asOptionalString(result.stopReason) });
  if (turnLimit) {
    effects.send({ event: 'agent', payload: { type: 'end', reason: turnLimit } });
    effects.finishCleanPrompt(result.usage);
    return;
  }
  const usage = formatUsage({ usage: result.usage });
  if (!state.emittedVisibleTextChunk && !state.emittedConcreteToolEvent && effects.modelUnavailableErrorCode) {
    const outputTokens = usage?.output_tokens;
    if (reportedPromptActivity(outputTokens, state.emittedToolCall, state.emittedTextChunk)) {
      effects.fail(
        'ACP session completed after reporting model activity, but did not produce visible assistant text, concrete tool results, or artifacts.',
        {
          retryable: true,
          details: {
            kind: 'acp_no_visible_output',
            output_tokens: outputTokens,
            raw_tool_update_seen: state.emittedToolCall,
            text_chunk_seen: state.emittedTextChunk,
          },
        },
      );
    } else {
      effects.fail(
        'ACP session completed without producing any assistant text. Refresh the AMR model list, choose a supported model, and retry this run.',
        { forceModelUnavailable: true },
      );
    }
    return;
  }
  effects.finishCleanPrompt(result.usage);
}

/** Handles a model selection ack and continues the handshake. */
export function handleModelSetAck({
  state,
  effects,
  result,
}: {
  state: AcpSessionState;
  effects: AcpSessionEffects;
  result: UnknownRecord;
}, _optional: Record<string, never> = {}): void {
  // A model request is only sent for an explicit model string.
  state.setModelRequestId = null;
  state.activeModel = currentModelFromSessionResult({ result }) ?? (effects.model as string);
  effects.send({ event: 'agent', payload: { type: 'status', label: 'model', model: state.activeModel } });
  if (result.configOptions !== undefined) state.configOptions = result.configOptions;
  sendEffortOrPrompt({ state, effects });
}

/** Top-level JSON-RPC result dispatcher, keyed by which request `expectedId`/`promptRequestId` is currently outstanding. */
export function routeResultById({
  state,
  effects,
  obj,
  result,
  rawLine,
}: {
  state: AcpSessionState;
  effects: AcpSessionEffects;
  obj: UnknownRecord;
  result: UnknownRecord | null;
  rawLine: string;
}, _optional: Record<string, never> = {}): void {
  if (obj.id !== state.expectedId || !result) return;
  if (state.expectedId === 1) {
    handleInitializeAck({ state, effects, result });
    return;
  }
  if (state.expectedId === 2) {
    handleSessionNewAck({ state, effects, result, rawLine });
    return;
  }
  if (state.promptRequestId !== null && obj.id === state.promptRequestId) {
    handlePromptResult({ state, effects, result });
    return;
  }
  if (obj.id === state.effortRequestId) { effects.sendPrompt(); return; }
  if (awaitingModelSelectionReply({ state, obj })) {
    handleModelSetAck({ state, effects, result });
  }
}

function reportMissingOffer(state: AcpSessionState, effects: AcpSessionEffects, obj: UnknownRecord, message: string) {
  if (!isOpenCodeAgent(effects.agentId) || !effects.model) return false;
  // Both replies invalidate the offer. Only a model-control refusal precedes the prompt.
  const control = isRejectedModelReply({ state, obj, effects });
  if (!control && (state.promptRequestId === null || obj.id !== state.promptRequestId)) return false;
  const match = /^(?:json-rpc id \d+: )?(?:(?:internal )?error: )?model not found: (\S+)$/i.exec(message);
  if (match?.[1] !== effects.model) return false;
  effects.fail('OpenCode model not found: ' + effects.model, {
    details: { kind: 'opencode_missing_model', model: effects.model, beforePrompt: control }, retryable: false,
  });
  return true;
}

function authenticationReply(state: AcpSessionState, obj: UnknownRecord, rpcErr: string) {
  return awaitingModelSelectionReply({ state, obj }) || /auth/i.test(rpcErr);
}

function unsupportedSelection(state: AcpSessionState, effects: AcpSessionEffects) {
  if (isOpenCodeAgent(effects.agentId)) {
    effects.fail('OpenCode cannot apply the selected model. Pick a model to continue.');
    return true;
  }
  warnUnsupportedModel({ state, effects });
  return false;
}
