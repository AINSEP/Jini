import { expect, test, vi } from 'vitest';
import { runToolScript } from '../tool-script.js';

test('passes the first admitted tool result into the next call and returns a projection', async () => {
  const invoke = vi.fn().mockResolvedValueOnce({ id: 'one' }).mockResolvedValueOnce({ title: 'A note' });
  const result = await runToolScript({ invoke, signal: new AbortController().signal, source: `
    const row = yield ['notes.search', { query: 'reading' }];
    const note = yield ['notes.read', { id: row.id }];
    return note.title.toUpperCase();
  ` });
  expect(invoke.mock.calls).toEqual([
    [{ toolId: 'notes.search', input: { query: 'reading' } }],
    [{ toolId: 'notes.read', input: { id: 'one' } }],
  ]);
  expect(result).toBe('A NOTE');
});

test('does not expose host globals or carry globals across runs', async () => {
  const invoke = vi.fn();
  const signal = new AbortController().signal;
  expect(await runToolScript({ signal, invoke, source: `
    globalThis.example = true;
    return [typeof process, typeof require, typeof fetch];
  ` })).toEqual(['undefined', 'undefined', 'undefined']);
  expect(await runToolScript({ signal, invoke, source: 'return typeof example;' })).toBe('undefined');
  expect(invoke).not.toHaveBeenCalled();
});

test('stops an infinite loop and never copies guest error text', async () => {
  const invoke = vi.fn();
  const signal = new AbortController().signal;
  await expect(runToolScript({ signal, invoke, source: 'while (true) {}' }))
    .rejects.toThrow('The script could not run within the sandbox.');
  await expect(runToolScript({ signal, invoke, source: 'throw Error("guest content");' }))
    .rejects.toThrow(/^The script could not run within the sandbox\.$/);
  expect(invoke).not.toHaveBeenCalled();
});

test('discards private host values when tool output cannot be serialized', async () => {
  const toJSON = () => { throw new Error('private tool data'); };
  const invoke = vi.fn().mockResolvedValue({ toJSON });
  await expect(runToolScript({ invoke, signal: new AbortController().signal, source: "yield ['notes.read', {}];" }))
    .rejects.toMatchObject({ message: 'A tool returned a value that the script cannot read.', cause: 'TOOL_OUTPUT_SERIALIZER_FAILED' });
});

test('bounds tool calls and rejects malformed messages before dispatch', async () => {
  const invoke = vi.fn().mockResolvedValue(null);
  const signal = new AbortController().signal;
  await expect(runToolScript({ signal, invoke, source: "yield ['notes.read', null];" }))
    .rejects.toThrow('Yield [toolId, input]');
  expect(invoke).not.toHaveBeenCalled();
  await expect(runToolScript({ signal, invoke, source: "while (true) yield ['notes.read', {}];" }))
    .rejects.toThrow('The script exceeded its tool call limit.');
  expect(invoke).toHaveBeenCalledTimes(12);
});

test('stops after a failed child or cancellation', async () => {
  const source = "yield ['notes.read', {}]; yield ['notes.read', {}];";
  const controller = new AbortController();
  const denied = new Error('Denied');
  const invoke = vi.fn().mockRejectedValueOnce(denied).mockImplementationOnce(async () => {
    controller.abort();
    return null;
  });
  await expect(runToolScript({ signal: controller.signal, invoke, source })).rejects.toBe(denied);
  expect(invoke).toHaveBeenCalledTimes(1);
  await expect(runToolScript({ signal: controller.signal, invoke, source })).rejects.toMatchObject({ name: 'AbortError' });
  expect(invoke).toHaveBeenCalledTimes(2);
});
