import { readCommandInputRecovery } from '@jini-ai/core';
import { randomUUID } from 'node:crypto';
import { createCatalogResultStorage, type PageText, type ResultScope } from './catalog-result-storage.js';
import { CommandRefusal } from './command-refusal.js';
import type { CallToolResult } from './adapters/sdk-wire.js';
import { appendNormalizationNotes, defineMcpTool, errorResult, mcpFailureReference, normalizationNotesFor,
  type McpToolContext, type McpToolDef } from './tool-protocol.js';

const INLINE_CHARS = 12000;
const MAX_STORED_CHARS = 8_000_000;
const MAX_SCOPE_CHARS = 2_000_000;
const MAX_RESULTS = 32;
const MAX_SCOPES = 32;
const MAX_CALLER_SCOPES = 8;
const MAX_CALLER_CHARS = 4_000_000;
const SMALL_BLOCK_CHARS = 1024;
const READ_INSTEAD = 'Do not repeat a write. Use a narrower read-only command.';

type CallerScope = { scope: ResultScope; owner?: ResultScope };

type SaveCatalog = (result: CallToolResult) => CallToolResult;

// The LRU holds at most 32 scopes, 32 pages and 2M characters per scope, and 8M characters total.
function createPageStore(generateId: () => string) {
  const scopes = new Map<ResultScope, Map<string, string>>();
  const owners = new Map<ResultScope, ResultScope>();
  let stored = 0;
  function touch(scope: ResultScope, bucket: Map<string, string>) {
    scopes.delete(scope);
    scopes.set(scope, bucket);
  }
  function evictScope(scope: ResultScope) {
    stored -= countChars(scopes.get(scope)!.values());
    scopes.delete(scope);
    owners.delete(scope);
  }
  function trimCaller(owner: ResultScope) {
    const owned = [...scopes].filter(([scope]) => owners.get(scope) === owner);
    let chars = owned.reduce((sum, [, bucket]) => sum + countChars(bucket.values()), 0);
    while (owned.length > MAX_CALLER_SCOPES || chars > MAX_CALLER_CHARS) {
      const [scope, bucket] = owned.shift()!;
      chars -= countChars(bucket.values());
      evictScope(scope);
    }
  }
  /** Evict oldest entries until the new result fits; limits are per scope, plus one total cap.
   * Apply the caller quota first so one caller's run churn cannot fill the shared store. */
  function save(scope: ResultScope, owner: ResultScope | undefined, texts: string[], chars: number) {
    const ids = texts.map(() => generateId());
    const bucket = scopes.get(scope) ?? new Map<string, string>();
    const previousChars = countChars(bucket.values());
    trimBucket(bucket, { count: texts.length, chars }, previousChars);
    texts.forEach((text, index) => bucket.set(ids[index]!, text));
    stored += countChars(bucket.values()) - previousChars;
    touch(scope, bucket);
    if (owner !== undefined) {
      owners.set(scope, owner);
      trimCaller(owner);
    }
    while (scopes.size > MAX_SCOPES || stored > MAX_STORED_CHARS) evictScope(scopes.keys().next().value!);
    return ids;
  }
  return { save,
    read(scope: ResultScope, id: string) {
      const bucket = scopes.get(scope);
      const text = bucket?.get(id);
      if (bucket && text !== undefined) touch(scope, bucket);
      return text;
    },
    clear() { scopes.clear(); owners.clear(); stored = 0; },
  };
}

function trimBucket(bucket: Map<string, string>, incoming: { count: number; chars: number }, chars: number) {
  while (bucket.size + incoming.count > MAX_RESULTS || chars + incoming.chars > MAX_SCOPE_CHARS) {
    const [id, text] = bucket.entries().next().value!;
    bucket.delete(id);
    chars -= text.length;
  }
}

function countChars(texts: Iterable<string>): number {
  let chars = 0;
  for (const text of texts) chars += text.length;
  return chars;
}

/** `limit` opts in to the clamp repair: a page size above the maximum is read at the maximum, with a note. */
const READ_TOOL_RESULT_INPUT_SCHEMA: McpToolDef['inputSchema'] = {
  type: 'object', required: ['resultId'], additionalProperties: false, properties: {
    resultId: { type: 'string', minLength: 1, description: 'The saved result ID from the oversized tool response.' },
    offset: { type: 'integer', minimum: 0, description: 'Zero-based UTF-16 offset. Start at 0 and continue from the previous page’s nextOffset.' },
    limit: { type: 'integer', minimum: 1, maximum: 8000, clamp: true, description: 'Maximum UTF-16 units to return. Defaults to 4000 and is capped at 8000.' },
  },
};

/** Keep large text in this MCP run rather than a CLI-owned spill file outside the site sandbox.
 * Text is paged losslessly; image/resource blocks and result error flags are preserved.
 * Pages belong to one run or one caller scope.
 */
export function createToolResultPages(_required: Record<string, never>, {
  generateId = randomUUID, scopeOf, callerOf, delegated = false,
}: { generateId?: () => string; scopeOf?: (ctx: McpToolContext) => ResultScope | undefined; callerOf?: (ctx: McpToolContext) => CallerScope | undefined; delegated?: boolean } = {}) {
  const store = createPageStore(generateId);
  const catalog = createCatalogResultStorage(generateId);
  const run = {};
  let closed = false;
  function callerScope(ctx?: McpToolContext): CallerScope | undefined {
    if (callerOf) return ctx && callerOf(ctx);
    const scope = scopeOf ? ctx && scopeOf(ctx) : run;
    return scope === undefined ? undefined : { scope };
  }
  return {
    tool: createReadToolResult((id, ctx) => {
      const scope = callerScope(ctx)?.scope;
      return scope === undefined ? undefined : store.read(scope, id) ?? catalog.read(scope, id);
    }),
    project({ result, ctx, oversize = 'refuse' }: {
      result: CallToolResult; ctx?: McpToolContext; oversize?: 'refuse' | 'catalog';
    }) {
      // Late calls must not refill a closed store. Keep any specific failure already returned by the tool.
      if (closed) return result.isError === true ? result : pageFailure(
        'TOOL_RESULT_UNAVAILABLE', `The run closed before its tool result could be delivered. ${READ_INSTEAD}`);
      const caller = callerScope(ctx);
      // Unbound callers have no authorized continuation channel.
      if (caller === undefined) return result;
      const { scope, owner } = caller;
      const saveCatalog: SaveCatalog | undefined = oversize === 'catalog'
        ? result => saveCatalogResult(result, text => catalog.save(scope, text), { ctx, delegated })
        : undefined;
      return projectToolResult(result, (texts, chars) => store.save(scope, owner, texts, chars), delegated, saveCatalog);
    },
    clear(_required: Record<string, never>) { closed = true; store.clear(); catalog.clear(); },
  };
}

function createReadToolResult(read: (resultId: string, ctx: McpToolContext) => PageText | undefined): McpToolDef {
  const purpose = 'Read the next page of a tool result that was too large to show at once.';
  return defineMcpTool({
    name: 'read_tool_result',
    purpose,
    description: [
      purpose,
      'Use when: A tool response gives you a saved result id instead of the full text.',
      "Don't use when: You need to read an uploaded or workspace file. Use read_file.",
      'Arguments: Pass the resultId from the tool response. Start at offset 0 and pass nextOffset as the new offset until it is null. Avoid shell commands that read files left by the client.',
      'Returns: One block with resultId, offset, nextOffset, and totalChars on the first line, followed by the exact saved text for that page.',
      'Side effects: Reads saved output for the current run without repeating the original action.',
      `Fails when: The id is unknown or evicted, belongs to an earlier run, or the offset is past the end. ${READ_INSTEAD}`,
    ].join('\n'),
    metadata: { title: 'Read saved tool output', search: {
      keywords: 'read saved tool result output page oversized truncated continuation offset pagination',
      queries: [
        'Read the rest of this oversized tool result.',
        'Get the next page using the saved result id.',
        'Show more of the tool output that was too large to display.',
      ],
    } },
    inputExample: { resultId: 'result-42', offset: 0 },
    inputSchema: READ_TOOL_RESULT_INPUT_SCHEMA,
    argumentNormalization: { clamp: true },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler({ args, ctx }) {
      const resultId = args['resultId'] as string;
      const text = read(resultId, ctx);
      // Missing and out-of-scope IDs intentionally receive the same response.
      if (text === undefined) throw new CommandRefusal({
        code: 'TOOL_RESULT_UNAVAILABLE', message: 'Saved result is unavailable in this run.',
        userAction: `Discard this result ID. Only use IDs returned in the current run. ${READ_INSTEAD}`,
      });
      const offset = (args['offset'] as number | undefined) ?? 0;
      const limit = (args['limit'] as number | undefined) ?? 4000;
      const page = readResultPage(text, offset, limit, ctx);
      const cursor = { resultId, offset, nextOffset: page.end < text.length ? page.end : null, totalChars: text.length };
      return { content: [{ type: 'text', text: `${JSON.stringify(cursor)}\n${page.body}` }] };
    },
  });
}

function readResultPage(text: PageText, offset: number, limit: number, ctx: McpToolContext) {
  // EOF is a valid cursor and returns an empty final page.
  if (offset > text.length) throw new CommandRefusal({
    code: 'TOOL_RESULT_OFFSET_INVALID',
    message: `Saved-result offset ${offset} is outside the valid range 0 to ${text.length}.`,
    userAction: 'Start at offset 0 or use nextOffset from the previous page.',
  });
  const start = Math.max(0, offset - 1);
  const end = Math.min(text.length, offset + limit);
  // Read one neighbor on either side so boundary checks also work for stored catalog pages.
  let window: string;
  try {
    window = text.slice(start, Math.min(text.length, end + 1));
  } catch (error) {
    mcpFailureReference({ error, step: 'Read catalog continuation', operation: 'mcp.tool.result.read', ctx });
    throw new CommandRefusal({ code: 'TOOL_RESULT_STORAGE_FAILED',
      message: 'The saved catalog continuation could not be read.', userAction: 'Retry the read-only catalog command.' });
  }
  const boundary = scalarPageEnd(window, { offset: offset - start, end: end - start, requestedOffset: offset });
  return { end: start + boundary, body: window.slice(offset - start, boundary) };
}

function scalarPageEnd(text: string, { offset, end, requestedOffset }: {
  offset: number; end: number; requestedOffset: number;
}): number {
  // Rounding the caller's offset silently could duplicate or discard a character.
  if (splitsSurrogatePair(text, offset)) throw new CommandRefusal({
    code: 'TOOL_RESULT_OFFSET_INVALID',
    message: `Saved-result offset ${requestedOffset} splits a Unicode character.`,
    userAction: `Resume at offset ${requestedOffset - 1} to read the full character.`,
  });
  // End before the pair unless that would stall a one-unit read at a supplementary character.
  if (splitsSurrogatePair(text, end)) return end === offset + 1 ? end + 1 : end - 1;
  return end;
}

function splitsSurrogatePair(text: string, offset: number): boolean {
  return (text.codePointAt(offset - 1) ?? 0) > 0xffff;
}

function projectToolResult(result: CallToolResult, save: (texts: string[], chars: number) => string[], delegated: boolean,
  saveCatalog: SaveCatalog | undefined): CallToolResult {
  // The selected descriptor is the one bounded exception to paging: the engine needs it to repair
  // this call even when its client only forwards MCP text, without a second discovery round trip.
  if (result.isError === true && readCommandInputRecovery({ value: result.structuredContent })) return result;
  const { structuredContent, ...rest } = result;
  const structuredText = JSON.stringify(structuredContent) ?? '';
  const pageStructured = structuredText.length > INLINE_CHARS;
  const content: CallToolResult['content'] = pageStructured
    ? [...result.content, { type: 'text', text: structuredText }] : result.content;
  const texts = content.flatMap(block => block.type === 'text' ? [block.text] : []);
  const totalChars = countChars(texts);
  if (totalChars <= INLINE_CHARS) return result;
  const retained = texts.filter(text => text.length > SMALL_BLOCK_CHARS);
  const retainedChars = countChars(retained);
  // Keep a catalog reply retrievable when its text cannot fit in one memory-store transaction.
  if (!fitsSavedScope(retained, retainedChars, totalChars)) return saveCatalog?.(result) ?? pageFailure(
    'TOOL_RESULT_LIMIT_EXCEEDED', `Tool result exceeds the saved-result limit. ${READ_INSTEAD} Never use Bash to read CLI spill files.`);

  const ids = save(retained, retainedChars).values();
  // Copy the envelope so private normalization notes survive until rendering, not into the page text.
  return { ...(pageStructured ? rest : result), content: content.map((block, index) =>
    pageResultBlock(block, { ids, delegated, structured: pageStructured && index === content.length - 1 })) };
}

function fitsSavedScope(retained: string[], retainedChars: number, totalChars: number): boolean {
  // Keep small metadata blocks inline; page medium blocks too when their combined size spills.
  // Admit one response atomically so its later blocks cannot evict its earlier block IDs.
  return retained.length <= MAX_RESULTS && retainedChars <= MAX_SCOPE_CHARS && totalChars - retainedChars <= 4000;
}

function pageResultBlock(block: CallToolResult['content'][number], { ids, delegated, structured }: {
  ids: IterableIterator<string>; delegated: boolean; structured: boolean;
}): CallToolResult['content'][number] {
  if (block.type !== 'text' || block.text.length <= SMALL_BLOCK_CHARS) return block;
  const label = structured ? 'structured tool result (JSON)' : 'tool result';
  return { ...block, text: savedResultText({ id: ids.next().value!, length: block.text.length, delegated, label }) };
}

function savedResultText({ id, length, delegated, label }: { id: string; length: number; delegated: boolean; label: string }) {
  const input = { resultId: id, offset: 0 };
  const command = delegated
    ? `execute_readonly_delegated_tool(${JSON.stringify({ toolId: 'read_tool_result', input })})`
    : `read_tool_result(${JSON.stringify(input)})`;
  return `Saved ${label} (${length} characters). Read it with ${command}; follow nextOffset until null. Never use Bash or shell commands to read saved tool results.`;
}

function pageFailure(code: string, message: string): CallToolResult {
  return { ...errorResult({ message }), structuredContent: { code, message } };
}

function plainCatalogText({ content, ...metadata }: CallToolResult): string | undefined {
  const [block] = content;
  // Preserve the normal text representation for catalog descriptors. Other envelopes need their full JSON.
  if (Object.keys(metadata).some(key => key !== 'isError') || content.length !== 1 || block?.type !== 'text'
    || Object.keys(block).length !== 2) return undefined;
  return block.text;
}

function saveCatalogResult(result: CallToolResult, save: (text: string) => string, { ctx, delegated }: {
  ctx: McpToolContext | undefined; delegated: boolean;
}): CallToolResult {
  const plain = plainCatalogText(result);
  const label = plain === undefined ? 'catalog tool result envelope (JSON)' : 'tool result';
  try {
    const text = plain ?? JSON.stringify(result);
    const id = save(text);
    return appendNormalizationNotes({
      ...(result.isError === undefined ? {} : { isError: result.isError }),
      content: [{ type: 'text', text: savedResultText({ id, length: text.length, delegated, label }) }],
    }, normalizationNotesFor(result));
  } catch (error) {
    // A storage failure is actionable and never exposes the backing file path.
    if (ctx !== undefined) mcpFailureReference({ error, step: 'Save catalog continuation', operation: 'mcp.tool.result.save', ctx });
    return pageFailure('TOOL_RESULT_STORAGE_FAILED', 'The catalog continuation could not be saved. Retry with a narrower catalog read.');
  }
}
