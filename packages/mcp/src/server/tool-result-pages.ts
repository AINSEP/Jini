import { readCommandInputRecovery, ToolInputError } from '@jini-ai/core';
import { randomUUID } from 'node:crypto';
import type { CallToolResult } from './adapters/sdk-wire.js';
import type { McpToolContext, McpToolDef } from './tool-protocol.js';

const INLINE_CHARS = 12000;
const MAX_STORED_CHARS = 8_000_000;
const MAX_RESULTS = 32;
const MAX_NAMED_SCOPES = 32;
const SMALL_BLOCK_CHARS = 1024;

type Scope = object | string;
class SavedScope {
  readonly ref = new WeakRef(this);
  readonly results = new Map<string, string>();
  constructor(readonly key: object, readonly name?: string) {}
}

function createPageStore(generateId: () => string) {
  let buckets = new WeakMap<object, SavedScope>();
  const named = new Map<string, object>();
  // Dead bindings release their pages immediately at GC. Their weak slots stay charged until evicted.
  const lru = new Map<WeakRef<SavedScope>, number>();
  let stored = 0;
  function bucketFor(scope: Scope) {
    const key = typeof scope === 'string' ? named.get(scope) : scope;
    return key === undefined ? undefined : buckets.get(key);
  }
  function touch(bucket: SavedScope, chars = countChars(bucket.results.values())) {
    stored += chars - (lru.get(bucket.ref) ?? 0);
    lru.delete(bucket.ref);
    lru.set(bucket.ref, chars);
    if (bucket.name === undefined) return;
    named.delete(bucket.name);
    named.set(bucket.name, bucket.key);
  }
  function evict(ref: WeakRef<SavedScope>) {
    stored -= lru.get(ref)!;
    lru.delete(ref);
    const bucket = ref.deref();
    if (!bucket) return;
    buckets.delete(bucket.key);
    if (bucket.name !== undefined) named.delete(bucket.name);
  }
  /** Evict oldest entries until the new result fits; limits are per scope, plus one total cap. */
  function reserve(scope: Scope, count: number, chars: number) {
    const old = bucketFor(scope);
    if (old) trimBucket(old, count);
    else if (typeof scope === 'string' && named.size === MAX_NAMED_SCOPES) evict(buckets.get(named.values().next().value!)!.ref);
    while (stored + chars > MAX_STORED_CHARS) evict(lru.keys().next().value!);
    return bucketFor(scope) ?? (typeof scope === 'string' ? new SavedScope({}, scope) : new SavedScope(scope));
  }
  function save(scope: Scope, texts: string[], chars: number) {
    const ids = texts.map(() => generateId());
    const bucket = reserve(scope, texts.length, chars);
    texts.forEach((text, index) => bucket.results.set(ids[index]!, text));
    buckets.set(bucket.key, bucket);
    touch(bucket);
    return ids;
  }
  function trimBucket(bucket: SavedScope, incomingCount: number) {
    while (bucket.results.size + incomingCount > MAX_RESULTS) bucket.results.delete(bucket.results.keys().next().value!);
    touch(bucket);
  }
  return { save,
    read(scope: Scope, id: string) {
      const bucket = bucketFor(scope);
      const text = bucket?.results.get(id);
      if (bucket && text !== undefined) touch(bucket, lru.get(bucket.ref)!);
      return text;
    },
    clear() { buckets = new WeakMap(); named.clear(); lru.clear(); stored = 0; },
  };
}

function countChars(texts: Iterable<string>): number {
  let chars = 0;
  for (const text of texts) chars += text.length;
  return chars;
}

/** `limit` opts in to the clamp repair: a page size above the maximum is read at the maximum, with a note. */
const READ_TOOL_RESULT_INPUT_SCHEMA: McpToolDef['inputSchema'] = {
  type: 'object', required: ['resultId'], additionalProperties: false, properties: {
    resultId: { type: 'string', minLength: 1 }, offset: { type: 'integer', minimum: 0 },
    limit: { type: 'integer', minimum: 1, maximum: 8000, clamp: true },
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
    project({ result, ctx }: { result: CallToolResult; ctx?: McpToolContext }) {
      const scope = callerScope(ctx);
      return scope === undefined ? result : projectToolResult(result, (texts, chars) => store.save(scope, texts, chars), delegated);
    },
    clear(_required: Record<string, never>) { store.clear(); },
  };
}

function createReadToolResult(read: (resultId: string, ctx: McpToolContext) => string | undefined): McpToolDef {
  return {
    name: 'read_tool_result',
    description: 'Read a page of a saved oversized tool result in this run. Use resultId from the tool response, offset (default 0), and limit (default 4000, max 8000). Returns one text block: JSON cursor metadata on its first line, then exact result text. Follow nextOffset until null. Unknown/evicted IDs fail; repeat the original tool with a narrower query. Never read CLI spill files with Bash.',
    inputSchema: READ_TOOL_RESULT_INPUT_SCHEMA,
    argumentNormalization: { clamp: true },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler({ args, ctx }) {
      const resultId = args['resultId'] as string;
      const text = read(resultId, ctx);
      if (text === undefined) throw new ToolInputError({ message: 'Saved result is unavailable in this run. Repeat the original tool call with a narrower query.' });
      const offset = (args['offset'] as number | undefined) ?? 0;
      if (offset > text.length) throw new RangeError('offset exceeds the saved result length.');
      const end = Math.min(text.length, offset + ((args['limit'] as number | undefined) ?? 4000));
      const cursor = { resultId, offset, nextOffset: end < text.length ? end : null, totalChars: text.length };
      return { content: [{ type: 'text', text: `${JSON.stringify(cursor)}\n${text.slice(offset, end)}` }] };
    },
  };
}

function projectToolResult(result: CallToolResult, save: (texts: string[], chars: number) => string[], delegated: boolean): CallToolResult {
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
  // Admit every page in the reply at once so none of its pointers can evict another.
  const retained = texts.filter(text => text.length > SMALL_BLOCK_CHARS);
  const retainedChars = countChars(retained);
  if (retained.length > MAX_RESULTS || retainedChars > MAX_STORED_CHARS || totalChars - retainedChars > 4000) return { isError: true, content: [{ type: 'text',
    text: 'Tool result exceeds the saved-result limit. Repeat the original tool call with a narrower query. Never use Bash to read CLI spill files.' }] };
  const ids = save(retained, retainedChars).values();
  return { ...(pageStructured ? rest : result), content: content.map((block, index) =>
    pageResultBlock(block, { ids, delegated, structured: pageStructured && index === content.length - 1 })) };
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
