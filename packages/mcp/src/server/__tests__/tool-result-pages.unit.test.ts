import { expect, it, onTestFinished } from 'vitest';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { createToolResultPages } from '../tool-result-pages.js';
import { handleToolCall } from '../tool-protocol.js';

function text(result: CallToolResult): string {
  const block = result.content[0];
  if (block?.type !== 'text') throw new Error('Expected model-visible text');
  return block.text;
}

it('a saved oversized result is readable in full through a tool without opening a shell file', async () => {
  const pages = createToolResultPages({}, { generateId: () => 'saved-a' });
  const original = 'first line\n' + 'abcdef'.repeat(6000) + '\nlast line';
  const projected = pages.project({ result: { content: [{ type: 'text', text: original }] } });
  expect(text(projected)).toContain('read_tool_result');
  expect(text(projected)).toContain('"resultId":"saved-a"');
  expect(text(projected)).not.toContain('Never use Bash');
  expect(text(projected).length).toBeLessThan(12000);
  let recovered = '';
  for (let offset = 0; offset < original.length; offset += 4000) {
    const result = await handleToolCall({ name: pages.tool.name, tools: new Map([[pages.tool.name, pages.tool]]),
      ctx: { baseUrl: 'http://unused', fetchImpl: fetch } }, { rawArgs: { resultId: 'saved-a', offset } });
    expect(result.isError).not.toBe(true);
    const page = text(result);
    recovered += page.slice(page.indexOf('\n') + 1);
  }
  expect(recovered).toBe(original);
});

it('paging preserves images, resource blocks, error flags and small results', () => {
  const pages = createToolResultPages({}, { generateId: () => 'saved-a' });
  const image = { type: 'image' as const, data: 'aGVsbG8=', mimeType: 'image/png' };
  const resource = { type: 'resource_link' as const, uri: 'https://example.com/result', name: 'result' };
  const small = { content: [{ type: 'text' as const, text: 'short' }, image, resource], isError: true };
  expect(pages.project({ result: small })).toEqual(small);
  const result = pages.project({ result: { ...small, content: [{ type: 'text', text: 'x'.repeat(15000) }, image, resource] } });
  expect(result.content.slice(1)).toEqual([image, resource]);
  expect(result.isError).toBe(true);
});

it('saved results stay isolated to one run and become unavailable after cleanup', async () => {
  const first = createToolResultPages({}, { generateId: () => 'saved-a' });
  const second = createToolResultPages({});
  first.project({ result: { content: [{ type: 'text', text: 'x'.repeat(15000) }] } });
  const read = (pages: typeof first) => handleToolCall({ name: pages.tool.name,
    tools: new Map([[pages.tool.name, pages.tool]]), ctx: { baseUrl: 'http://unused', fetchImpl: fetch } },
  { rawArgs: { resultId: 'saved-a' } });
  expect((await read(first)).isError).not.toBe(true);
  const retried = await read(second);
  expect(retried.isError).toBe(true);
  expect(text(retried)).toContain('Discard this result ID. Only use IDs returned in the current run.');
  expect(text(retried)).toContain('Do not repeat a write. Use a narrower read-only command.');
  first.clear({});
  expect((await read(first)).isError).toBe(true);
});

it('many saved results evict the oldest with read-only guidance that never asks to repeat a write', async () => {
  let id = 0;
  const pages = createToolResultPages({}, { generateId: () => `saved-${++id}` });
  for (let n = 0; n < 33; n++) pages.project({ result: { content: [{ type: 'text', text: 'x'.repeat(15000) }] } });
  const read = async (resultId: string) => handleToolCall({ name: pages.tool.name, tools: new Map([[pages.tool.name, pages.tool]]),
    ctx: { baseUrl: 'http://unused', fetchImpl: fetch } }, { rawArgs: { resultId } });
  expect((await read('saved-1')).isError).toBe(true);
  expect(text(await read('saved-1'))).toContain('Do not repeat a write. Use a narrower read-only command.');
  expect((await read('saved-33')).isError).not.toBe(true);
});

it.each([[15_000, 3], [250_001, 28]])('evicts only within the caller scope for %i-character pages (oldest surviving ID %i)', async (size, firstKept) => {
  let id = 0;
  const pages = createToolResultPages({}, { generateId: () => `saved-${++id}`, scopeOf: ctx => ctx.baseUrl });
  const alice = { baseUrl: 'alice', fetchImpl: fetch };
  const bob = { baseUrl: 'bob', fetchImpl: fetch };
  const result = { content: [{ type: 'text' as const, text: 'x'.repeat(size) }] };
  pages.project({ result, ctx: alice });
  for (let n = 0; n < 33; n++) pages.project({ result, ctx: bob });
  const read = (ctx: typeof alice, resultId: string) => handleToolCall({
    name: pages.tool.name, tools: new Map([[pages.tool.name, pages.tool]]), ctx,
  }, { rawArgs: { resultId, limit: 4 } });
  expect(text(await read(alice, 'saved-1'))).toBe(`${JSON.stringify({ resultId: 'saved-1', offset: 0, nextOffset: 4, totalChars: size })}\nxxxx`);
  expect((await read(bob, 'saved-1')).isError).toBe(true);
  expect((await read(bob, 'saved-2')).isError).toBe(true);
  expect((await read(bob, `saved-${firstKept - 1}`)).isError).toBe(true);
  expect((await read(bob, `saved-${firstKept}`)).isError).toBeUndefined();
  expect((await read(bob, 'saved-34')).isError).toBeUndefined();
});

it('keeps scope A readable after a large save and an oversized refusal in scope B', async () => {
  let id = 0;
  const pages = createToolResultPages({}, { generateId: () => `saved-${++id}`, scopeOf: ctx => ctx.baseUrl });
  const ctx = (baseUrl: string) => ({ baseUrl, fetchImpl: fetch });
  const save = (scope: string, size: number) => pages.project({
    ctx: ctx(scope), result: { content: [{ type: 'text', text: 'x'.repeat(size) }] },
  });
  save('A', 200_000);
  expect(text(save('B', 2_000_000))).toContain('"resultId":"saved-2"');
  expect(save('B', 7_900_000).isError).toBe(true);
  const read = (scope: string, resultId: string) => handleToolCall({
    name: pages.tool.name, tools: new Map([[pages.tool.name, pages.tool]]), ctx: ctx(scope),
  }, { rawArgs: { resultId, limit: 1 } });
  expect(text(await read('A', 'saved-1'))).toBe('{"resultId":"saved-1","offset":0,"nextOffset":1,"totalChars":200000}\nx');
  expect(text(await read('B', 'saved-2'))).toBe('{"resultId":"saved-2","offset":0,"nextOffset":1,"totalChars":2000000}\nx');
});

it('enforces the 8M global character cap by evicting the whole least recently used scope', async () => {
  let id = 0;
  const bound = {};
  const pages = createToolResultPages({}, { generateId: () => `saved-${++id}`, scopeOf: ctx => ctx.baseUrl === 'bound' ? bound : ctx.baseUrl });
  const scope = (baseUrl: string) => ({ baseUrl, fetchImpl: fetch });
  const save = (name: string, size: number) => pages.project({ ctx: scope(name), result: { content: [{ type: 'text', text: 'x'.repeat(size) }] } });
  const read = (name: string, resultId: string) => handleToolCall({
    name: pages.tool.name, tools: new Map([[pages.tool.name, pages.tool]]), ctx: scope(name),
  }, { rawArgs: { resultId, limit: 1 } });
  save('bound', 2_000_000);
  save('named', 1_000_000);
  save('named', 1_000_000);
  expect((await read('bound', 'saved-1')).isError).toBeUndefined();
  save('retained', 2_000_000);
  save('incoming', 2_000_000);
  expect((await read('named', 'saved-2')).isError).toBeUndefined();
  expect((await read('bound', 'saved-1')).isError).toBeUndefined();
  expect((await read('retained', 'saved-4')).isError).toBeUndefined();
  expect((await read('incoming', 'saved-5')).isError).toBeUndefined();
  save('overflow', 12_001);
  expect((await read('named', 'saved-2')).isError).toBe(true);
  expect((await read('named', 'saved-3')).isError).toBe(true);
  expect((await read('bound', 'saved-1')).isError).toBeUndefined();
  expect((await read('retained', 'saved-4')).isError).toBeUndefined();
  expect((await read('incoming', 'saved-5')).isError).toBeUndefined();
  expect((await read('overflow', 'saved-6')).isError).toBeUndefined();
});

it.each(['named', 'mixed'])('keeps only the most recently used scopes below the character cap (%s keys)', async kind => {
  let id = 0;
  const contexts = Array.from({ length: 33 }, (_, index) => ({ baseUrl: `caller-${index + 1}`, fetchImpl: fetch }));
  const objectScopes = new Map(contexts.filter((_, index) => index % 2 === 1).map(context => [context.baseUrl, {}]));
  const pages = createToolResultPages({}, { generateId: () => `saved-${++id}`,
    scopeOf: ctx => (kind === 'mixed' ? objectScopes.get(ctx.baseUrl) : undefined) ?? ctx.baseUrl });
  const ctx = (n: number) => contexts[n - 1]!;
  const save = (n: number) => pages.project({ ctx: ctx(n), result: { content: [{ type: 'text', text: 'x'.repeat(12_001) }] } });
  const read = (n: number) => handleToolCall({ name: pages.tool.name, tools: new Map([[pages.tool.name, pages.tool]]), ctx: ctx(n) },
    { rawArgs: { resultId: `saved-${n}`, limit: 1 } });
  for (let n = 1; n <= 32; n++) save(n);
  expect((await read(1)).isError).toBeUndefined();
  save(33);
  expect((await read(2)).isError).toBe(true);
  expect((await read(1)).isError).toBeUndefined();
  expect((await read(33)).isError).toBeUndefined();
});

it('a result larger than the cache budget fails explicitly without publishing unreadable IDs', () => {
  const pages = createToolResultPages({});
  const result = pages.project({ result: { content: Array.from({ length: 33 }, () => ({ type: 'text' as const, text: 'x'.repeat(15000) })) } });
  expect(result.isError).toBe(true);
  expect(text(result)).toContain('Do not repeat a write. Use a narrower read-only command.');
  expect(text(result)).not.toContain('resultId');
});

it.each([{ offset: -1 }, { offset: 15001 }])('saved-result reads reject invalid ranges %j', async range => {
  const pages = createToolResultPages({}, { generateId: () => 'saved-a' });
  pages.project({ result: { content: [{ type: 'text', text: 'x'.repeat(15000) }] } });
  const result = await handleToolCall({ name: pages.tool.name, tools: new Map([[pages.tool.name, pages.tool]]),
    ctx: { baseUrl: 'http://unused', fetchImpl: fetch } }, { rawArgs: { resultId: 'saved-a', ...range } });
  expect(result.isError).toBe(true);
});

it.each([[0, 1], [8001, 8000]])('saved-result read limit %j is repaired to the nearest bound, %j, instead of refused', async (limit, read) => {
  const pages = createToolResultPages({}, { generateId: () => 'saved-a' });
  pages.project({ result: { content: [{ type: 'text', text: 'x'.repeat(15000) }] } });
  const result = await handleToolCall({ name: pages.tool.name, tools: new Map([[pages.tool.name, pages.tool]]),
    ctx: { baseUrl: 'http://unused', fetchImpl: fetch } }, { rawArgs: { resultId: 'saved-a', limit } });
  expect(result.isError).toBeUndefined();
  const body = text(result);
  expect(JSON.parse(body.slice(0, body.indexOf('\n'))).nextOffset).toBe(read);
});

it('several medium text blocks are paged before their combined result spills, while protocol metadata stays inline', () => {
  let id = 0;
  const pages = createToolResultPages({}, { generateId: () => `saved-${++id}` });
  const marker = { type: 'text' as const, text: '{"jiniDelegatedResult":{"version":1,"toolUseId":"bridge-a"}}' };
  const result = pages.project({ result: { content: [marker,
    { type: 'text', text: 'a'.repeat(8000) }, { type: 'text', text: 'b'.repeat(8000) }] } });
  expect(result.content[0]).toEqual(marker);
  expect(JSON.stringify(result)).toContain('saved-1');
  expect(JSON.stringify(result)).toContain('saved-2');
  expect(JSON.stringify(result).length).toBeLessThan(12000);
});

it('a single response beyond the retained character budget is an explicit error', () => {
  const pages = createToolResultPages({});
  const result = pages.project({ result: { content: [
    { type: 'text', text: 'a'.repeat(1_000_000) }, { type: 'text', text: 'b'.repeat(1_000_001) }] } });
  expect(result.isError).toBe(true);
  expect(text(result)).toContain('saved-result limit');
  expect(text(result)).not.toContain('resultId');
});

it('preserves a catalog envelope across bounded pages and refuses the same oversized ordinary result', async () => {
  const pages = createToolResultPages({}, { generateId: () => 'saved-catalog', scopeOf: ctx => ctx.baseUrl });
  onTestFinished(() => pages.clear({}));
  const ctx = { baseUrl: 'owner', fetchImpl: fetch };
  const result: CallToolResult = {
    content: Array.from({ length: 33 }, (_, index) => ({ type: 'text', text: `Field ${index}: ${'🚀'.repeat(300)}` })),
    structuredContent: { count: 33 },
  };
  const projected = pages.project({ result, ctx, oversize: 'catalog' });
  expect(projected.isError).toBeUndefined();
  expect(projected.content).toHaveLength(1);
  expect(text(projected)).toContain('catalog tool result envelope (JSON)');
  expect(text(projected)).toContain('"resultId":"saved-catalog"');
  expect(JSON.stringify(projected).length).toBeLessThan(12_000);
  expect(pages.project({ result, ctx })).toMatchObject({ isError: true, structuredContent: { code: 'TOOL_RESULT_LIMIT_EXCEEDED' } });

  const read = (offset: number) => handleToolCall({
    name: pages.tool.name, tools: new Map([[pages.tool.name, pages.tool]]), ctx,
  }, { rawArgs: { resultId: 'saved-catalog', offset } });
  let recovered = '';
  let nextOffset: number | null = 0;
  for (let index = 0; index < 8 && nextOffset !== null; index++) {
    const page = text(await read(nextOffset));
    const newline = page.indexOf('\n');
    nextOffset = (JSON.parse(page.slice(0, newline)) as { nextOffset: number | null }).nextOffset;
    recovered += Buffer.from(page.slice(newline + 1), 'utf8').toString('utf8');
  }
  expect(nextOffset).toBeNull();
  expect(JSON.parse(recovered)).toEqual(result);
  pages.clear({});
  expect(await read(0)).toMatchObject({ isError: true, structuredContent: { code: 'TOOL_RESULT_UNAVAILABLE' } });
});

it('pages a large structured result instead of leaving the JSON body inline', async () => {
  const pages = createToolResultPages({}, { generateId: () => 'saved-json' });
  const structuredContent = { records: ['x'.repeat(15000)] };
  const projected = pages.project({ result: { content: [{ type: 'text', text: 'Record list' }], structuredContent } });
  expect(projected).not.toHaveProperty('structuredContent');
  expect(projected.content[0]).toEqual({ type: 'text', text: 'Record list' });
  expect(projected.content[1]).toMatchObject({ text: expect.stringContaining('"resultId":"saved-json"') });
  const ctx = { baseUrl: '', fetchImpl: fetch };
  const page = (offset: number) => handleToolCall({ name: pages.tool.name, tools: new Map([[pages.tool.name, pages.tool]]), ctx },
    { rawArgs: { resultId: 'saved-json', offset, limit: 8000 } });
  const first = text(await page(0));
  const second = text(await page(8000));
  expect(JSON.parse(first.slice(first.indexOf('\n') + 1) + second.slice(second.indexOf('\n') + 1))).toEqual(structuredContent);
});

it('keeps another caller’s page when one caller cycles through many run scopes', async () => {
  let id = 0;
  const pages = createToolResultPages({}, { generateId: () => `saved-${++id}`, callerOf: ctx => ({ scope: ctx.baseUrl, owner: ctx.baseUrl.split('/')[0]! }) });
  const context = (baseUrl: string) => ({ baseUrl, fetchImpl: fetch });
  const result = { content: [{ type: 'text' as const, text: 'x'.repeat(15_000) }] };
  const alice = context('alice/run');
  const latestBob = context('bob/39');
  pages.project({ result, ctx: alice });
  for (let run = 0; run < 40; run++) pages.project({ result, ctx: context(`bob/${run}`) });
  const read = (ctx: typeof alice, resultId: string) => handleToolCall({
    name: pages.tool.name, tools: new Map([[pages.tool.name, pages.tool]]), ctx,
  }, { rawArgs: { resultId, limit: 1 } });
  expect((await read(alice, 'saved-1')).isError).toBeUndefined();
  expect((await read(context('bob/0'), 'saved-2')).isError).toBe(true);
  expect((await read(latestBob, 'saved-41')).isError).toBeUndefined();
});
