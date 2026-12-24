/** @module agent-protocol/acp/session-permission
 * Answers an ACP agent's `session/request_permission` calls for one attached
 * session: well-formed option filtering, the default policy, the injected
 * `onPermissionRequest` handler, and fail-closed cancellation. Split out of
 * `session-run.ts` to keep each module under the file-size limit.
 */
import { isDeepStrictEqual } from 'node:util';
import type { JsonRpcId, UnknownRecord } from './types.js';
import { asObject } from './json.js';
import { sendRpcResult, isJsonRpcId, choosePermissionOutcome } from './rpc.js';
import { clearStageTimer, resetStageTimer, sendAgent, type AcpRun } from './session-run.js';
import { showRefusedToolCall } from './session-native-tools.js';
import type { AcpPermissionDecision, AcpPermissionOption, AcpPermissionRequest, AttachAcpSessionOptions } from './session-types.js';

/** ACP `PermissionOptionKind` values; other offered options are ignored. */
const ACP_PERMISSION_OPTION_KINDS: readonly string[] = ['allow_once', 'allow_always', 'reject_once', 'reject_always'];
/** ACP `ToolKind` values; anything else is logged as `other`. */
const ACP_TOOL_KINDS: readonly string[] = ['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'switch_mode', 'other'];

/** The well-formed options of a permission request: a non-empty `optionId`
 * and an ACP `PermissionOptionKind`; anything else offered is ignored. */
function offeredPermissionOptions(params: UnknownRecord | null): AcpPermissionOption[] {
  if (!Array.isArray(params?.options)) return [];
  return params.options.filter((option): option is AcpPermissionOption => {
    const record = asObject({ value: option });
    return typeof record?.optionId === 'string' && record.optionId !== '' &&
      typeof record.kind === 'string' && ACP_PERMISSION_OPTION_KINDS.includes(record.kind);
  });
}

/** The tool call's ACP `ToolKind` for permission logging, `other` when absent or unknown. */
function permissionToolKind(toolCall: UnknownRecord | null): string {
  return typeof toolCall?.kind === 'string' && ACP_TOOL_KINDS.includes(toolCall.kind) ? toolCall.kind : 'other';
}

/** The permission decision used when no `onPermissionRequest` handler is
 * injected: the option `choosePermissionOutcome` picks under the run's
 * `permissionMode` / `cliParity`, or a cancellation when it picks none. */
function defaultPermissionDecision(
  { optionRecords }: { optionRecords: AcpPermissionOption[] },
  {
    permissionMode,
    cliParity,
  }: { permissionMode?: AttachAcpSessionOptions['permissionMode']; cliParity?: boolean | undefined } = {},
): AcpPermissionDecision {
  const optionId = choosePermissionOutcome({ options: optionRecords }, { ...(permissionMode ? { permissionMode } : {}), ...(cliParity ? { cliParity: true } : {}) });
  return optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' };
}

interface PermissionReply {
  run: AcpRun;
  requestId: JsonRpcId;
  toolCall: UnknownRecord | null;
  optionRecords: AcpPermissionOption[];
}

// One status event per request. Only protocol categories leave this
// boundary: titles, names, option ids and raw arguments can contain
// commands, paths or credentials.
function logPermissionDecision({ run, toolCall }: { run: AcpRun; toolCall: UnknownRecord | null }, { selected }: { selected?: AcpPermissionOption } = {}): void {
  try {
    const tool = permissionToolKind(toolCall);
    sendAgent({ run,
      payload: { type: 'status', label: 'acp_permission', detail: `tool=${tool} decision=${selected?.kind ?? 'cancelled'}` },
    });
  } catch {
    // Host telemetry must not turn a handled request into a run failure.
  }
}

function respondToPermission(reply: PermissionReply, decision: AcpPermissionDecision): void {
  const { run, requestId, optionRecords, toolCall } = reply;
  run.pendingPermissionRequests.delete(requestId);
  if (run.aborted || run.finished) return;
  // Anything but an offered option (including an invalid handler result) cancels.
  const choice = asObject({ value: decision });
  // A host approval can arrive after session/cancel was sent.
  const selected = !run.cancelRequested && choice?.outcome === 'selected'
    ? optionRecords.find((option) => option.optionId === choice.optionId)
    : undefined;
  resetStageTimer({ run, label: 'session/request_permission' });
  try {
    sendRpcResult({ writable: run.stdin, id: requestId, result: {
      outcome: selected ? { outcome: 'selected', optionId: selected.optionId } : { outcome: 'cancelled' },
    } });
  } catch {
    // A broken pipe cannot carry a response; ordinary transport lifecycle
    // handling still owns process failure, not the permission decision.
  }
  logPermissionDecision({ run, toolCall }, selected === undefined ? {} : { selected });
}

function suppliedInput(value: unknown): unknown {
  if (value == null || (typeof value === 'object' && Object.keys(value).length === 0)) return;
  return value;
}

/** The arguments used for a card must be supported by the frames that carry input. */
function permissionToolInput({ run, toolCall }: { run: AcpRun; toolCall: UnknownRecord | null }): unknown {
  const id = typeof toolCall?.toolCallId === 'string' ? toolCall.toolCallId : null;
  const seen = suppliedInput(id === null ? undefined : run.state.toolCallInputs.get(id));
  const sent = suppliedInput(toolCall?.rawInput);
  // Agents can send empty placeholders. Conflicting real inputs leave the card
  // without arguments, while requests that need no card still reach host policy.
  if (sent !== undefined && seen !== undefined && !isDeepStrictEqual(sent, seen)) return;
  return seen ?? sent;
}

function permissionRequestFor(reply: PermissionReply, params: UnknownRecord, signal: AbortSignal): AcpPermissionRequest {
  const { run, requestId, toolCall, optionRecords } = reply;
  const toolInput = permissionToolInput({ run, toolCall });
  return {
    requestId,
    sessionId: typeof params.sessionId === 'string' ? params.sessionId : null,
    toolCall: toolCall ?? null,
    options: optionRecords,
    rawParams: params,
    ...(toolInput === undefined ? {} : { toolInput }),
    signal,
  };
}

/** A run with a fixed answer asks no handler. It only ever allows once, so no allow rule is saved, and a
 * request it does not allow is shown in the chat. */
function answerFixedPermission(reply: PermissionReply, fixedPermission: NonNullable<AttachAcpSessionOptions['fixedPermission']>): void {
  const { run, requestId, toolCall, optionRecords } = reply;
  const decision = defaultPermissionDecision({ optionRecords }, { permissionMode: fixedPermission === 'allow-once' ? 'bypass' : 'restricted' });
  const allowed = decision.outcome === 'selected'
    && optionRecords.some((option) => option.optionId === decision.optionId && option.kind === 'allow_once');
  if (!allowed && !run.cancelRequested && !run.aborted && !run.finished) {
    try {
      showRefusedToolCall({ state: run.state, effects: run.options, toolCall, fallbackId: `permission-${requestId}` });
    } catch {
      // Showing the refusal must not leave the request unanswered.
    }
  }
  respondToPermission(reply, decision);
}

function askPermissionHandler(reply: PermissionReply, params: UnknownRecord, signal: AbortSignal): void {
  const { run, optionRecords } = reply;
  const { onPermissionRequest, personalToolPermission, permissionMode, cliParity } = run.options;
  const cancel = () => respondToPermission(reply, { outcome: 'cancelled' });
  const answer = (decision: AcpPermissionDecision | Promise<AcpPermissionDecision>) => {
    Promise.resolve(decision).then((value) => respondToPermission(reply, value), cancel);
  };
  try {
    const { fixedPermission } = run.options;
    if (fixedPermission) return answerFixedPermission(reply, fixedPermission);
    const request = permissionRequestFor(reply, params, signal);
    const personal = personalToolPermission?.(request);
    if (personal) return answer(personal);
    if (!onPermissionRequest) {
      respondToPermission(reply, defaultPermissionDecision({ optionRecords }, { permissionMode, cliParity }));
      return;
    }
    answer(onPermissionRequest(request));
  } catch {
    cancel();
  }
}

export function replyPermission({ run, raw }: { run: AcpRun; raw: UnknownRecord }, _optional: Record<string, never> = {}): void {
  const params = asObject({ value: raw.params });
  const toolCall = asObject({ value: params?.toolCall });
  const id = { value: raw.id };
  if (!isJsonRpcId(id)) {
    // No response can be correlated without a valid id; drop it rather
    // than failing the run.
    logPermissionDecision({ run, toolCall });
    return;
  }
  const reply: PermissionReply = {
    run, requestId: id.value, toolCall, optionRecords: offeredPermissionOptions(params),
  };
  if (!params) {
    respondToPermission(reply, { outcome: 'cancelled' });
    return;
  }
  const abandoned = new AbortController();
  run.pendingPermissionRequests.set(id.value, () => {
    abandoned.abort();
    logPermissionDecision({ run, toolCall });
  });
  // Human decision time is outside the agent's inactivity budget. All timer
  // resets stay paused until the last pending permission response is sent.
  clearStageTimer({ run });
  askPermissionHandler(reply, params, abandoned.signal);
}
