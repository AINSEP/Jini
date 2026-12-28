import { expect, it } from 'vitest';
import { createAiTraceRecorder } from '../recorder.js';
import { createRecordingAiTraceSink } from '../sinks.js';
import type { AiTraceToolCall } from '../types.js';

type Step = Record<string, unknown>;

function trace(steps: readonly Step[]) {
  const sink = createRecordingAiTraceSink();
  const recorder = createAiTraceRecorder({ sink, runId: 'r', agentId: 'claude' }, { capture: 'full', now: () => 100 });
  for (const step of steps) recorder.observe(step);
  recorder.finish({ outcome: 'failed' });
  const calls = sink.events.filter((event): event is AiTraceToolCall => event.kind === 'tool_call');
  const finished = sink.events.at(-1);
  if (finished?.kind !== 'run_finished') throw new Error('no run_finished');
  return { totals: finished.totals, links: Object.fromEntries(calls.map(call => [call.toolCallId.split(':tool:')[1], call.delegatedToolUseId])) };
}

const use = (id: string, name: string, input: unknown, bridge = false) => ({ type: 'tool_use', id, name, input, ...(bridge ? { toolOrigin: 'bridge' } : {}) });
const result = (toolUseId: string, isError = false) => ({ type: 'tool_result', toolUseId, content: isError ? 'boom' : 'ok', isError });
const gateway = (id: string, toolId: string, input: unknown) => use(id, 'mcp__jini__execute_delegated_tool', { toolId, input });

it('counts a failed delegated call once and links the wrapper to the tool it ran', () => {
  const { totals, links } = trace([
    gateway('cli', 'content_post_update', { id: 1 }), use('bridge', 'content_post_update', { id: 1 }, true),
    result('bridge', true), result('cli', true),
  ]);
  expect(totals).toMatchObject({ toolCalls: 1, toolErrors: 1 });
  expect(links.cli).toBe('bridge');
});

it('links each of two parallel calls to the bridge call with its own input', () => {
  const { totals, links } = trace([
    gateway('a', 'page_get', { id: 1 }), gateway('b', 'page_get', { id: 2 }),
    use('two', 'page_get', { id: 2 }, true), use('one', 'page_get', { id: 1 }, true),
    result('two'), result('one'), result('a'), result('b'),
  ]);
  expect(totals).toMatchObject({ toolCalls: 2, toolErrors: 0 });
  expect(links).toMatchObject({ a: 'one', b: 'two' });
});

it('links a direct MCP call by equal input', () => {
  const { totals, links } = trace([
    use('cli', 'mcp__jini__theme_read_file', { path: 'a' }), use('bridge', 'theme_read_file', { path: 'a' }, true),
    result('bridge', true), result('cli', true),
  ]);
  expect(totals).toMatchObject({ toolCalls: 1, toolErrors: 1 });
  expect(links.cli).toBe('bridge');
});

it('links a gateway call whose result never arrived, so an interrupted failure counts once', () => {
  const { totals, links } = trace([
    gateway('cli', 'page_get', { id: 1 }), use('bridge', 'page_get', { id: 1 }, true), result('bridge', true),
  ]);
  expect(totals).toMatchObject({ toolCalls: 1, toolErrors: 1 });
  expect(links.cli).toBe('bridge');
});

it('keeps a call refused before the bridge as its own failure', () => {
  const { totals, links } = trace([
    gateway('refused', 'page_delete', { id: 1 }), result('refused', true),
    gateway('cli', 'page_get', { id: 1 }), use('bridge', 'page_get', { id: 1 }, true), result('bridge'), result('cli'),
  ]);
  expect(totals).toMatchObject({ toolCalls: 2, toolErrors: 1 });
  expect(links).toMatchObject({ refused: undefined, cli: 'bridge' });
});

it('does not link a failed wrapper to a successful call of the same tool', () => {
  const { totals } = trace([
    gateway('cli', 'page_get', { id: 1 }), use('bridge', 'page_get', { id: 1 }, true), result('bridge'), result('cli', true),
  ]);
  expect(totals).toMatchObject({ toolCalls: 2, toolErrors: 1 });
});
