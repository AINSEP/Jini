import { readCommandInputRecovery, ToolInputError } from '@jini-ai/core';
import { randomUUID } from 'node:crypto';
import type { CallToolResult } from './adapters/sdk-wire.js';
import { defineMcpTool, type McpToolContext, type McpToolDef } from './tool-protocol.js';

const INLINE_CHARS = 12000;
const MAX_STORED_CHARS = 8_000_000;
const MAX_SCOPE_CHARS = 2_000_000;
const MAX_RESULTS = 32;
const MAX_SCOPES = 32;
const SMALL_BLOCK_CHARS = 1024;
const READ_INSTEAD = 'Do not repeat a write. Use a narrower read-only command.';

type Scope = object | string;

// The LRU holds at most 32 scopes, 32 pages and 2M characters per scope, and 8M characters total.
function createPageStore(generateId: () => string) {
  const scopes = new Map<Scope, Map<string, string>>();
  let stored = 0;
  function touch(scope: Scope, bucket: Map<string, string>) {
    scopes.delete(scope);
    scopes.set(scope, bucket);
  }
  function evictOldestScope() {
    const [scope, bucket] = scopes.entries().next().value!;
    stored -= countChars(bucket.values());
    scopes.delete(scope);
  }
  /** Evict oldest entries until the new result fits; limits are per scope, plus one total cap. */
  function save(scope: Scope, texts: string[], chars: number) {
    const ids = texts.map(() => generateId());
    const bucket = scopes.get(scope) ?? new Map<string, string>();
    const previousChars = countChars(bucket.values());
    trimBucket(bucket, { count: texts.length, chars }, previousChars);
    texts.forEach((text, index) => bucket.set(ids[index]!, text));
    stored += countChars(bucket.values()) - previousChars;
    touch(scope, bucket);
    while (scopes.size > MAX_SCOPES || stored > MAX_STORED_CHARS) evictOldestScope();
    return ids;
  }
  return { save,
    read(scope: Scope, id: string) {
      const bucket = scopes.get(scope);
      const text = bucket?.get(id);
      if (bucket && text !== undefined) touch(scope, bucket);
      return text;
    },
    clear() { scopes.clear(); stored = 0; },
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
    offset: { type: 'integer', minimum: 0, description: 'Zero-based character offset. Start at 0 and continue from the previous page’s nextOffset.' },
    limit: { type: 'integer', minimum: 1, maximum: 8000, clamp: true, description: 'Maximum characters to return. Defaults to 4000 and is capped at 8000.' },
  },
};

/** Keep large text in this MCP run rather than a CLI-owned spill file outside the site sandbox.
 * Text is paged losslessly; image/resource blocks and result error flags pass through unchanged.
 * Pages belong to one run or one caller scope.
 */
export function createToolResultPages(_required: Record<string, never>, {
  generateId = randomUUID, scopeOf, delegated = false,
}: { generateId?: () => string; scopeOf?: (ctx: McpToolContext) => Scope | undefined; delegated?: boolean } = {}) {
  const store = createPageStore(generateId);
  const run = {};
  const callerScope = (ctx?: McpToolContext) => scopeOf ? ctx && scopeOf(ctx) : run;
  return {
    tool: createReadToolResult((id, ctx) => {
      const scope = callerScope(ctx);
      return scope === undefined ? undefined : store.read(scope, id);
    }),
    /** `oversize: 'inline'` keeps a result the store cannot hold whole readable: catalog reads are
     * answered in full rather than refused for size. Ordinary tool calls keep the explicit refusal. */
    project({ result, ctx, oversize = 'refuse' }: { result: CallToolResult; ctx?: McpToolContext; oversize?: 'refuse' | 'inline' }) {
      const scope = callerScope(ctx);
      return scope === undefined ? result : projectToolResult(result, (texts, chars) => store.save(scope, texts, chars), delegated, oversize);
    },
    clear(_required: Record<string, never>) { store.clear(); },
  };
}

function createReadToolResult(read: (resultId: string, ctx: McpToolContext) => string | undefined): McpToolDef {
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
      `Fails when: The id is unknown or evicted, or the offset is past the end. ${READ_INSTEAD}`,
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
      if (text === undefined) throw new ToolInputError({ message: `Saved result is unavailable in this run. ${READ_INSTEAD}` });
      const offset = (args['offset'] as number | undefined) ?? 0;
      if (offset > text.length) throw new RangeError('offset exceeds the saved result length.');
      const end = Math.min(text.length, offset + ((args['limit'] as number | undefined) ?? 4000));
      const cursor = { resultId, offset, nextOffset: end < text.length ? end : null, totalChars: text.length };
      return { content: [{ type: 'text', text: `${JSON.stringify(cursor)}\n${text.slice(offset, end)}` }] };
    },
  });
}

function projectToolResult(result: CallToolResult, save: (texts: string[], chars: number) => string[], delegated: boolean,
  oversize: 'refuse' | 'inline'): CallToolResult {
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
  if (!fitsSavedScope(retained, retainedChars, totalChars)) return oversize === 'inline' ? result : { isError: true, content: [{ type: 'text',
    text: `Tool result exceeds the saved-result limit. ${READ_INSTEAD} Never use Bash to read CLI spill files.` }] };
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
  const input = { resultId: ids.next().value!, offset: 0 };
  const command = delegated
    ? `execute_readonly_delegated_tool(${JSON.stringify({ toolId: 'read_tool_result', input })})`
    : `read_tool_result(${JSON.stringify(input)})`;
  const label = structured ? 'structured tool result (JSON)' : 'tool result';
  return { ...block, text: `Saved ${label} (${block.text.length} characters). Read it with ${command}; follow nextOffset until null. Never use Bash or shell commands to read saved tool results.` };
}
