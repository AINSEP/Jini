/**
 * @module ai-trace/delegated-link
 *
 * Links a CLI's wrapper call to the bridge call that ran it. A delegated (or direct MCP) call is
 * reported twice: by the CLI that asked for it and by the daemon bridge that ran it. The result
 * marker links only successful calls, and only when a host turns it on, so without this an
 * unmarked or failed call counts twice and nothing says which tool the wrapper ran.
 */
import { canonicalJson, CanonicalJsonError } from '../../records.js';

/** One bridge execution seen so far. */
export interface BridgeCall {
  readonly id: string;
  readonly name: string;
  readonly inputKey: string | undefined;
  /** Order of its start among all calls, so a wrapper only takes a call made after it. */
  readonly order: number;
  /** Unset while the call is still running. */
  isError?: boolean;
  claimed: boolean;
}

/** `execute_delegated_tool` and its read-only companion, bare or as `mcp__<server>__…`. */
export const DELEGATED_GATEWAY = /^(?:mcp__[\w-]+__)?execute_(?:readonly_)?delegated_tool$/u;

/** The server `@jini-ai/mcp` registers; only its direct tools also run through the bridge. */
const DIRECT_PREFIX = 'mcp__jini__';

function record(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'string') {
    try { value = JSON.parse(value) as unknown; }
    catch { return undefined; } // A refused call can carry malformed text; it names no inner tool.
  }
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** A comparable form of an input, or `undefined` when it has no JSON form. */
export function inputKey({ input }: { input: unknown }): string | undefined {
  try { return canonicalJson({ value: { input: record(input) ?? input ?? null } }); }
  catch (error) {
    // An input with no JSON form cannot be compared; the call can still be linked by name.
    if (error instanceof CanonicalJsonError) return undefined;
    throw error;
  }
}

type InnerCall = { name: string; input: unknown; byName: boolean };

/** The gateway's arguments, unwrapped from a sole `args`, `input` or `arguments` envelope. */
function gatewayArguments(input: unknown): Record<string, unknown> | undefined {
  const outer = record(input);
  if (!outer) return undefined;
  const [only, ...rest] = Object.keys(outer);
  const wrapped = rest.length === 0 && (only === 'args' || only === 'input' || only === 'arguments');
  return wrapped ? record(outer[only]) ?? outer : outer;
}

/** The tool a CLI call asks the bridge to run, or `undefined` when it is not such a call. */
function innerCall({ name, input }: { name: string; input: unknown }): InnerCall | undefined {
  if (!DELEGATED_GATEWAY.test(name)) {
    return name.startsWith(DIRECT_PREFIX) ? { name: name.slice(DIRECT_PREFIX.length), input, byName: false } : undefined;
  }
  const args = gatewayArguments(input);
  if (!args || typeof args.toolId !== 'string' || !args.toolId) return undefined;
  return { name: args.toolId.replace(/^mcp__jini__/u, ''), input: Object.hasOwn(args, 'input') ? args.input : args.args, byName: true };
}

/**
 * The unclaimed bridge call a finished CLI call stands for. Equal inputs win; a gateway call also
 * matches by name, because the bridge can receive repaired arguments. Outcomes must agree, so a call
 * refused before the bridge never takes a successful call's row. Claims the match.
 * @param required.isError - `undefined` when the CLI call never reported, which matches either outcome.
 * @complexity O(b) for b bridge calls.
 */
function claimBridgeCall(
  { calls, name, input, order, isError }: { calls: readonly BridgeCall[]; name: string; input: unknown; order: number; isError: boolean | undefined },
): string | undefined {
  const inner = innerCall({ name, input });
  if (!inner) return undefined;
  const open = calls.filter(call => !call.claimed && call.order > order && call.name === inner.name
    && (isError === undefined || (call.isError ?? false) === isError));
  const key = inputKey({ input: inner.input });
  const match = open.find(call => key !== undefined && call.inputKey === key) ?? (inner.byName ? open[0] : undefined);
  if (!match) return undefined;
  match.claimed = true;
  return match.id;
}

/** The parts of a recorded call that decide which bridge execution it belongs to. */
export interface LinkableCall {
  readonly bridgeToolUseId?: string;
  readonly delegatedToolUseId?: string;
  readonly name: string;
  readonly input: unknown;
  readonly order: number;
}

/**
 * Records a bridge call's outcome, or finds which bridge call a CLI call stands for. A link the
 * result marker already proved wins, and claims its bridge call.
 * @returns The bridge id to link the call to, or the marker's own `link`.
 * @complexity O(b) for b bridge calls.
 */
export function bridgeLink(
  { calls, tool, link, isError }: { calls: readonly BridgeCall[]; tool: LinkableCall; link: string | null; isError: boolean | undefined },
): string | null {
  if (tool.bridgeToolUseId) {
    const own = calls.find(call => call.id === tool.bridgeToolUseId);
    if (own && isError !== undefined) own.isError = isError;
    return link;
  }
  const marked = tool.delegatedToolUseId ?? link;
  if (marked !== null) {
    const call = calls.find(entry => entry.id === marked);
    if (call) call.claimed = true;
    return link;
  }
  return claimBridgeCall({ calls, name: tool.name, input: tool.input, order: tool.order, isError }) ?? null;
}

/** The bridge execution a call is, or stands for. */
export function bridgeKey(tool: { readonly bridgeToolUseId?: string; readonly delegatedToolUseId?: string }): string | undefined {
  return tool.bridgeToolUseId ?? tool.delegatedToolUseId;
}

export function turnToolKey(tool: { readonly id: string; readonly bridgeToolUseId?: string; readonly delegatedToolUseId?: string }): string {
  const bridge = bridgeKey(tool);
  return bridge === undefined ? `tool:${tool.id}` : `bridge:${bridge}`;
}

/** One call through a CLI is reported twice: by the bridge that ran it and by the CLI that asked for
 * it, linked by `delegatedToolUseId`. Both rows are kept; the totals count the call once. */
export function countTool(
  { bridged, totals }: { bridged: Map<string, boolean>; totals: { toolCalls: number; toolErrors: number } },
  { tool, isError }: { tool: { readonly bridgeToolUseId?: string; readonly delegatedToolUseId?: string }; isError: boolean },
): void {
  const key = bridgeKey(tool);
  const previous = key === undefined ? undefined : bridged.get(key);
  if (key !== undefined) bridged.set(key, previous === true || isError);
  if (previous === undefined) totals.toolCalls += 1;
  if (isError && previous !== true) totals.toolErrors += 1;
}
