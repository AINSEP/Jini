import type { ToolResultMediaBlock } from "@jini-ai/core/contracts/site/chat-core";
import { isNonArrayRecord } from "@jini-ai/core/records";
import { batchOutcomeFor, redactValueInTurns } from '@jini-ai/core';
import type { ToolInputFailureStage } from '@jini-ai/protocol';
import type { ToolExecutionResult } from "./tool-executor-types.js";
import { APPROVAL_TIMEOUT_MESSAGE } from './tool-executor-approval.js';

/**
 * Extracts UI-renderable media blocks from a tool handler's raw MCP-style content envelope
 * (`{ content: [...] }`), for `delegated-tool-bridge.ts` and `agent-executor.ts` to attach to the
 * `tool_result` wire event's new `media` field (`@jini-ai/protocol`'s `events.ts`).
 *
 * ## Why this is not `tool-result-surfaces.ts`
 *
 * That module's whitelist governs a SECURITY property: which blocks may reach the model versus
 * which are withheld for a human-only UI resource (MCP-UI, still deferred). This module answers a
 * different question — "does this block carry displayable media a chat pane can render inline" —
 * and is deliberately narrower: it recognizes exactly one block type today (`image`), and has no
 * withhold-from-model concept of its own.
 *
 * The surface whitelist runs on the original output first. Its model-visible result still
 * contains images for MCP/model delivery. Only the event projection below serializes this
 * module's de-imaged remainder, alongside one `media` array for rendering.
 *
 * ## Why only `image`, and why blocks are silently skipped rather than reported
 *
 * `text` blocks already reach the model (and the UI, via `content`) through the existing flattened
 * string — duplicating them into `media` would be redundant, not additive, so this module leaves
 * them in `remainder` and never collects them. A block claiming `type: 'image'` without a string
 * `mimeType`/`data` is dropped rather than surfaced as a malformed-block error: a handler's return
 * value is untrusted input to this module (it may come from an external MCP server), and the
 * contract is "render what is well-formed, ignore what isn't" — the same fail-quiet posture
 * `serializeDelegatedToolOutput` already takes on a non-serializable output.
 */

interface ExtractResultMedia {
  /**
   * `output` with every recognized image block removed from its `content` array. Identical
   * reference to the input when nothing was extracted (not an envelope, no `content` array, or no
   * well-formed `image` blocks) — mirrors `tool-result-surfaces.ts`'s `SplitToolResultSurfaces`
   * same-reference contract for the common no-op case.
   */
  readonly remainder: unknown;
  /** Recognized image blocks, in arrival order. Empty when nothing was extracted. */
  readonly media: readonly ToolResultMediaBlock[];
}

/** Narrows one loosely-typed content-array entry to a well-formed image arm of {@link ToolResultMediaBlock}, or
 *  `undefined` for anything else (wrong `type`, or a `type: 'image'` block missing/mistyping
 *  `mimeType`/`data`). */
function asImageBlock(block: { value: unknown }): Extract<ToolResultMediaBlock, { type: 'image' }> | undefined {
  if (!isNonArrayRecord(block) || block.value['type'] !== 'image') return undefined;
  const { mimeType, data, title, href } = block.value;
  if (typeof mimeType !== 'string' || typeof data !== 'string') return undefined;
  // Untrusted extras are kept only as strings, so a caption or link can never smuggle an object.
  return { type: 'image', mimeType, data, ...(typeof title === 'string' ? { title } : {}), ...(typeof href === 'string' ? { href } : {}) };
}

/**
 * Splits a tool handler's raw return value into its recognized media blocks and the remainder,
 * without modifying the model-facing output. Run the surface whitelist on the original first.
 *
 * @param output - A tool handler's raw return value (`ToolExecutionResult.output` when
 * `status === 'completed'`). Non-envelope values (the overwhelming majority of tools, which return
 * plain JSON) pass through untouched with no media.
 * @complexity O(n) in the number of content blocks.
 */
export function extractResultMedia({ output }: { readonly output: unknown }): ExtractResultMedia {
  const candidate = { value: output };
  if (!isNonArrayRecord(candidate)) return { remainder: output, media: [] };
  const content = candidate.value['content'];
  if (!Array.isArray(content)) return { remainder: output, media: [] };

  const media: ToolResultMediaBlock[] = [];
  const kept: unknown[] = [];
  for (const entry of content) {
    const image = asImageBlock({ value: entry });
    if (image) media.push(image);
    else kept.push(entry);
  }

  if (media.length === 0) return { remainder: output, media: [] };
  return { remainder: { ...candidate.value, content: kept }, media };
}

/** Converts arbitrary registered-tool output into the string-bearing run protocol. */
export function serializeDelegatedToolOutput({ output }: { readonly output: unknown }): string {
  if (typeof output === 'string') return output;
  if (output === undefined) return '';
  try {
    const serialized = JSON.stringify(output);
    return serialized === undefined ? String(output) : serialized;
  } catch {
    return String(output);
  }
}

function confirmationDenialContent({ errorCode, error }: ToolExecutionResult): string {
  return errorCode && error ? error : 'Tool execution denied during confirmation.';
}

function policyDenialContent({ errorCode, error }: ToolExecutionResult): string {
  return (errorCode && error) || 'Tool execution denied by policy.';
}

/**
 * Maps a `ToolExecutionResult`'s status to the visible output or failure reason returned
 * by the delegated-tool bridge.
 */
export function resultContent({ result }: { readonly result: ToolExecutionResult }): string {
  switch (result.status) {
    case 'completed':
      return serializeDelegatedToolOutput({ output: result.output });
    case 'denied':
      return policyDenialContent(result);
    case 'confirmation-denied':
      return confirmationDenialContent(result);
    case 'timed-out':
      return result.approvalTimedOut === true ? APPROVAL_TIMEOUT_MESSAGE : 'Tool execution timed out.';
    case 'cancelled':
      return 'Tool execution cancelled.';
    case 'failed':
      return result.error ?? 'Tool execution failed.';
    // Every status is handled; adding one must add its mapping above.
    default: return result.status satisfies never;
  }
}

/**
 * Masks credentials and card numbers in a tool result before it is recorded. Personal data such as email addresses
 * stays, because it is what many tools are asked to return.
 */
async function redactToolOutput({ output }: { readonly output: unknown }): Promise<unknown> {
  // In turns: a result can hold thousands of records, and the host's event loop waits on this.
  return output === undefined ? output : redactValueInTurns({ value: output }, { redactPii: 'cards-only', turn });
}

function turn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** The call failed, a batch in it did not complete, or its output says it is an error. */
function isFailedResult({ result }: { result: ToolExecutionResult }): boolean {
  if (result.status !== 'completed') return true;
  if ((batchOutcomeFor({ output: result.output }) ?? 'completed') !== 'completed') return true;
  const output = { value: result.output };
  return isNonArrayRecord(output) && output.value.isError === true;
}

/** Projects a model-safe result into the saved event: pixels occur only in `media`.
 * `errorMessage` is set only from the executor's own error: an output flagged `isError`, or a
 * failed batch, is the tool's output and not an error message.
 * Uses the existing serializer and status mapping; callers keep the original for the model.
 * @complexity O(n) output bytes, with O(n) transient serialization space. */
export async function projectToolResultEvent({ result }: { result: ToolExecutionResult }, _options = {}): Promise<{ content: string; isError?: true; media?: readonly ToolResultMediaBlock[]; failureStage?: ToolInputFailureStage; errorMessage?: string }> {
  const { remainder, media } = extractResultMedia({ output: result.output });
  const isError = isFailedResult({ result });
  const error = await recordedToolError(result);
  return {
    content: resultContent({ result: { ...result, ...(error === undefined ? {} : { error }),
      output: await redactToolOutput({ output: remainder }) } }),
    ...(isError ? { isError: true } : {}),
    ...(error ? { errorMessage: error } : {}),
    ...(isError && result.failureStage ? { failureStage: result.failureStage } : {}),
    ...(media.length > 0 ? { media } : {}),
  };
}

async function recordedToolError({ status, error }: ToolExecutionResult): Promise<string | undefined> {
  if (status === 'completed' || !error) return undefined;
  return String(await redactToolOutput({ output: error }));
}
