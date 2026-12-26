/** agy's documented stream-json protocol, distinct from Gemini CLI's legacy wire format.
 * https://antigravity.google/docs/cli/headless/#tool-calls-in-the-stream */
type Frame = Record<string, unknown>;
type Emit = (event: Frame) => void;

const NO_REPLY_MESSAGES = {
  permission_denied: 'Antigravity returned no reply after denying a tool action.',
  mcp_bridge_unavailable: 'Antigravity returned no reply because the MCP bridge was unavailable.',
  timeout: 'Antigravity returned no reply after a tool timed out.',
  unknown: 'Antigravity returned no reply after a tool failed without a recognized error code.',
} as const;

type NoReplyReason = keyof typeof NO_REPLY_MESSAGES;
type NoReplyEvent = { type: 'error'; code: 'NO_REPLY'; reason: NoReplyReason; message: string };

export interface AntigravityStreamState {
  textEmitted: boolean;
  toolUses: Set<string>;
  toolResults: Set<string>;
  toolFailure?: NoReplyReason;
  noReplyEmitted?: boolean;
}

function record(value: unknown): Frame {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Frame : {};
}

/** Native edits record paths, never patches or complete document contents. */
export function nativeTool({ name, parameters }: { name: string; parameters: Frame }, _options = {}) {
  if (name === 'run_command') return { name: 'Bash', input: { command: parameters.CommandLine } };
  if (name === 'write_to_file') return { name: 'Write', input: { file_path: parameters.TargetFile } };
  if (name === 'replace_file_content' || name === 'multi_replace_file_content') {
    return { name: 'Edit', input: { file_path: parameters.TargetFile } };
  }
  return { name, input: parameters };
}

function emitToolUse({ id, name, parameters, emit, state }: {
  id: string; name: string; parameters: unknown; emit: Emit; state: AntigravityStreamState;
}): void {
  if (state.toolUses.has(id)) return;
  state.toolUses.add(id);
  const tool = nativeTool({ name, parameters: record(parameters) });
  emit({ type: 'tool_use', id, name: tool.name, input: parameters === undefined ? {} : tool.input });
}

/** ACTIVE and DONE can describe the same call; a DONE-only receipt must also be audited. */
function toolStep({ step, emit, state }: { step: Frame; emit: Emit; state: AntigravityStreamState }, _options = {}) {
  if (typeof step.conversation_id !== 'string' || typeof step.step_index !== 'number') return;
  const info = record(step.tool_info);
  const name = info.name ?? step.tool_name;
  if (typeof name !== 'string') return;
  // A tool-name-only ACTIVE frame cannot supply the command/path yet; wait for its receipt.
  // agy 1.5.25 can send ERROR as the only receipt, also without parameters.
  const terminal = step.state === 'DONE' || step.state === 'ERROR';
  if (info.parameters === undefined && !terminal) return;
  const id = `${step.conversation_id}:${step.step_index}`;
  emitToolUse({ id, name, parameters: info.parameters, emit, state });
  if (terminal) toolResult({ failedStep: step.state === 'ERROR', info, id, emit, state });
}

function nativeFailureReason({ error }: { error: Frame }): NoReplyReason {
  const evidence = error.type ?? error.code;
  const code = typeof evidence === 'string' ? evidence.toLowerCase() : '';
  if (code === 'permission_denied') return 'permission_denied';
  if (code === 'mcp_bridge_unavailable') return 'mcp_bridge_unavailable';
  if (code === 'timeout' || code === 'deadline_exceeded') return 'timeout';
  // Google's documented timeout format is evidence. Arbitrary occurrences of "timeout" are not.
  const diagnostic = error['message'];
  if (typeof diagnostic === 'string' && /^MCP tool call to server "[^"\r\n]{1,256}" timed out after \d/.test(diagnostic)) return 'timeout';
  return 'unknown';
}

const FAILED_TOOL_COPY: Record<NoReplyReason, string> = {
  permission_denied: 'Antigravity denied permission for this tool.',
  mcp_bridge_unavailable: 'Antigravity could not reach the MCP bridge for this tool.',
  timeout: 'Antigravity reported that this tool timed out.',
  unknown: 'Antigravity marked this tool step as failed without a recognized error code.',
};

function toolResult({ failedStep, info, id, emit, state }: {
  failedStep: boolean; info: Frame; id: string; emit: Emit; state: AntigravityStreamState;
}, _options = {}) {
  if (state.toolResults.has(id)) return;
  state.toolResults.add(id);
  const error = record(info.error);
  const isError = failedStep || info.error != null;
  if (isError) {
    const reason = nativeFailureReason({ error });
    if (reason !== 'unknown' || state.toolFailure === undefined) state.toolFailure = reason;
    // ERROR frames can include credentials or local paths in free-form error text.
    if (failedStep) {
      emit({ type: 'tool_result', toolUseId: id, content: FAILED_TOOL_COPY[reason], isError: true });
      return;
    }
  }
  const content = typeof error.message === 'string' ? error.message : info.output;
  emit({ type: 'tool_result', toolUseId: id, content: typeof content === 'string' ? content : '', isError });
}

function responseText({ text, emit, state }: { text: unknown; emit: Emit; state: AntigravityStreamState }, _options = {}) {
  if (typeof text !== 'string' || text.length === 0) return;
  // Preserve whitespace deltas for rendering, but whitespace alone is not an answer.
  if (text.trim().length > 0) state.textEmitted = true;
  emit({ type: 'text_delta', delta: text });
}

function emitNoReply({ result, emit, state }: { result: Frame; emit: Emit; state: AntigravityStreamState }): void {
  if (state.textEmitted || state.noReplyEmitted) return;
  // Denied actions are terminal evidence. Don't guess a failure for successful tool-only turns.
  const denied = Array.isArray(result.denied_actions) && result.denied_actions.length > 0;
  const reason = denied ? 'permission_denied' : state.toolFailure;
  if (reason === undefined) return;
  state.noReplyEmitted = true;
  const event: NoReplyEvent = { type: 'error', code: 'NO_REPLY', reason, message: NO_REPLY_MESSAGES[reason] };
  emit(event);
}

/** The terminal response repeats streamed deltas. Errors must survive even on exit zero. */
function terminalResult({ result, emit, state }: { result: Frame; emit: Emit; state: AntigravityStreamState }, _options = {}) {
  if (!state.textEmitted) responseText({ text: result.response, emit, state });
  if (result.status !== 'SUCCESS') {
    emit({ type: 'error', message: typeof result.error === 'string' ? result.error : 'Antigravity did not complete the turn.' });
  } else {
    emitNoReply({ result, emit, state });
  }
  if (result.usage !== undefined) {
    const usage = record(result.usage);
    // The terminal result's usage covers every model call of the turn.
    emit({ type: 'usage', inputSumsModelCalls: true, usage: { input_tokens: usage.input_tokens, output_tokens: usage.output_tokens,
      thought_tokens: usage.thinking_tokens, cached_read_tokens: usage.cache_read_tokens } });
  }
}

/** Translate real tool receipts through the shared tool_use/tool_result audit channel.
 * Pure except for the caller-owned parser state and event sink. O(1) per frame.
 * Failure classification also inspects the frame's diagnostic text without publishing it.
 */
export function handleAntigravityEvent({ frame, emit, state }: {
  frame: unknown; emit: Emit; state: AntigravityStreamState;
}, _options: Record<string, never> = {}): boolean {
  const obj = record(frame);
  if (obj.event === 'init') {
    emit({ type: 'status', label: 'initializing', model: record(obj.init).model });
    return true;
  }
  if (obj.event === 'result') {
    terminalResult({ result: record(obj.result), emit, state });
    return true;
  }
  if (obj.event !== 'step_update') return false;
  const step = record(obj.step_update);
  if (step.step_type === 'agent_response') responseText({ text: step.text_delta, emit, state });
  if (step.step_type === 'tool') toolStep({ step, emit, state });
  return true;
}
