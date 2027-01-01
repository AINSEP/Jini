import { EventEmitter } from 'node:events';
import type { request } from 'node:http';
import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { createToolRegistry, ToolInputError } from '@jini-ai/core';
import { hasUnknownToolCall } from '@jini-ai/chat/server/durable-runs';
import { translateRunAgentPayload, type RunAgentPayload } from '@jini-ai/chat/core/run-events';
import { createDelegatedToolBridge } from '../../delegated-tool-bridge.js';
import { createInMemoryEventLog } from '../../event-log.js';
import { createRemoteToolExecutor } from '../../remote-tool-executor.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { createToolExecutor } from '../../tool-executor.js';
import { writeToolExecution } from '../tool-execution-stream.js';

function transport(executor: Parameters<typeof writeToolExecution>[0]['executor']) {
  return (() => {
    const req = new EventEmitter();
    return Object.assign(req, {
      destroy() {},
      end(body: string) {
        const response = Object.assign(new PassThrough(), { statusCode: 200 });
        req.emit('response', response);
        void writeToolExecution({ call: JSON.parse(body), executor, stream: {
          signal: new AbortController().signal, response: new Response(),
          write: ({ line }) => { response.write(JSON.stringify(line) + '\n'); },
          end: () => { response.end(); },
        } });
      },
    });
  }) as unknown as typeof request;
}

it.each(['refused', 'unknown', 'already shown', 'unmarked input error'])('preserves wrapped card dispatch evidence for %s', async scenario => {
  const refused = scenario === 'refused';
  const registry = createToolRegistry({});
  const handler = vi.fn(async () => {
    if (scenario === 'unmarked input error') throw new ToolInputError({ message: 'Choose a kind.' });
    if (refused || scenario === 'already shown') throw new ToolInputError({ message: 'Choose a kind.', dispatch: 'not-dispatched' });
    throw new Error('unavailable');
  });
  registry.register({ descriptor: { id: 'card' }, policy: { authorize: () => 'allow' }, handler });
  const inner = createToolExecutor({ registry });
  const request = transport({
    async execute(call, options) {
      if (scenario === 'already shown') await options?.emitSurface?.({ channel: 'a2ui', payload: {} });
      const result = await inner.execute(call, options);
      return { ...result, status: 'unavailable' as const };
    },
  });
  const toolExecutor = createRemoteToolExecutor({ baseUrl: 'http://localhost', token: 'test' }, { request });
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor });
  const { run } = await lifecycle.start({ contextRef: 'card' });
  const input = {};
  const result = bridge.execute({ runId: run.id, toolId: 'card', toolUseId: 'call', input, principal: { id: 'user' } });
  if (refused) await expect(result).resolves.toMatchObject({ status: 'failed', errorKind: 'validation', error: 'Choose a kind.' });
  else await expect(result).rejects.toMatchObject({ code: 'TOOL_OUTCOME_UNKNOWN' });
  const events: RunAgentPayload[] = [];
  await lifecycle.stream({ runId: run.id, onEvent(event) {
    if (event.kind === 'agent') events.push(event.payload as RunAgentPayload);
  } });
  expect(events).toContainEqual(expect.objectContaining({ type: 'tool_result', isError: true }));
  expect(hasUnknownToolCall({ events: events.flatMap(payload => translateRunAgentPayload({ payload }) ?? []), input, toolId: 'card' })).toBe(!refused);
  expect(handler).toHaveBeenCalledTimes(1);
});
