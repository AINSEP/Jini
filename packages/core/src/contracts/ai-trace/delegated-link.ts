/**
 * @module ai-trace/delegated-link
 *
 * Links a CLI's wrapper call to the bridge call that ran it. A delegated (or direct MCP) call is
 * reported twice: by the CLI that asked for it and by the daemon bridge that ran it. The result
 * marker links only successful calls, and only when a host turns it on, so without this an
 * unmarked or failed call counts twice and nothing says which tool the wrapper ran.
 */
import { canonicalJson } from '../../records.js';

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
  catch { return undefined; } // Without a key the call can still be linked by name.
}

/** The tool a CLI call asks the bridge to run, or `undefined` when it is not such a call. */
function innerCall({ name, input }: { name: string; input: unknown }): { name: string; input: unknown; byName: boolean } | undefined {
  if (!DELEGATED_GATEWAY.test(name)) {
    return name.startsWith(DIRECT_PREFIX) ? { name: name.slice(DIRECT_PREFIX.length), input, byName: false } : undefined;
  }
  const outer = record(input);
  const only = outer && Object.keys(outer).length === 1 ? Object.keys(outer)[0] : undefined;
  const args = only === 'args' || only === 'input' || only === 'arguments' ? record(outer![only]) ?? outer : outer;
  const toolId = args?.toolId;
  if (typeof toolId !== 'string' || !toolId) return undefined;
  return { name: toolId.replace(/^mcp__jini__/u, ''), input: Object.hasOwn(args!, 'input') ? args!.input : args!.args, byName: true };
}

/**
 * The unclaimed bridge call a finished CLI call stands for. Equal inputs win; a gateway call also
 * matches by name, because the bridge can receive repaired arguments. Outcomes must agree, so a call
 * refused before the bridge never takes a successful call's row. Claims the match.
 * @param required.isError - `undefined` when the CLI call never reported, which matches either outcome.
 * @complexity O(b) for b bridge calls.
 */
export function claimBridgeCall(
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
