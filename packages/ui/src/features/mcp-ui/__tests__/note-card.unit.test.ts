import { expect, it, vi } from 'vitest';
import { createNoteCardTool } from '../cards.js';

const ctx = { executionId: 'one', principal: { id: 'owner' }, run: { id: 'turn' }, signal: new AbortController().signal };
it('emits a display-only note and exposes the original structured part to the host', async () => {
  const show = vi.fn();
  const tool = createNoteCardTool({ port: { show } });
  const input = { title: 'Deadline', lines: ['Tomorrow', 'Before noon'], suggestedReply: 'Remind me' };
  const emitSurface = vi.fn(async () => {});
  expect(await tool.handler({ ...ctx, input }, { emitSurface })).toEqual({ shown: true });
  const part = { kind: 'note', ...input };
  expect(show).toHaveBeenCalledWith({ part, executionId: 'one', runId: 'turn' });
  expect(emitSurface).toHaveBeenCalledWith({ channel: 'mcp-ui', payload: { resource: expect.objectContaining({
    resource: expect.objectContaining({ _meta: expect.objectContaining({ note: part }), text: expect.stringMatching(/Tomorrow Before noon[^]*You could reply: “Remind me”/) }),
  }) } });
});
it.each([{ lines: [] }, { lines: ['a', 'b', 'c'] }, { link: 'data:,text' }, { link: 'https://example.org', suggestedReply: 'yes' }])('rejects invalid notes', async overrides => {
  const show = vi.fn();
  await expect(createNoteCardTool({ port: { show } }).handler({ ...ctx, input: { title: 'Title', lines: ['line'], ...overrides } })).rejects.toThrow();
  expect(show).not.toHaveBeenCalled();
});
