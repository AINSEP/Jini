import { buildLocalCliContextRef } from "../transport-run.js";
import { expect, it } from 'vitest';
import { createAssistantTransportClient, type AssistantTransportPorts } from '../transport.js';
import { createAgUiRunClient } from '../ag-ui-transport.js';
import type { ChatMessage } from '../../messages.js';
import { notices } from '../../run-events/__tests__/fixture.js';

const handlers = { onEvent: () => {}, onDone: () => {}, onError: () => {} };
const history: ChatMessage[] = [{ id: 'u', role: 'user', content: 'Connect [token removed]', secretRedaction: { secretRedacted: true, count: 1 } }];

it('carries the signal in daemon, BYOK and AG-UI payloads without adding model prose to chat', async () => {
  const signal = new AbortController().signal;
  const byokBodies: Array<{ messages: unknown }> = [];
  const agUiBodies: Array<{ forwardedProps?: unknown }> = [];
  const agUi = createAgUiRunClient({ ports: {
    endpoint: '/ag-ui', runIdPrefix: 'ag:', customEventNames: { usage: 'usage', status: 'status', extensionPrefix: 'ext:' }, mintId: () => 'id',
    createAgent: () => ({ abortController: new AbortController(), abortRun: () => {},
      run: input => { agUiBodies.push(input); return { subscribe: observer => observer.next({ type: 'RUN_STARTED', threadId: 't', runId: 'ag:id' }) }; },
    }),
  } }, {});
  const ports: AssistantTransportPorts = {
    runsUrl: '/runs', byokTurnUrl: '/byok', byokRunIdPrefix: 'byok:', notices, mintId: () => 'id',
    projectPrompt: ({ prompt }) => prompt, projectInput: ({ input }) => input,
    bindRun: () => {}, runBinding: () => undefined, followRun: () => {}, agUi,
    acceptRun: async () => new Response(JSON.stringify({ run: { id: 'run' } })),
    fetch: async (_url, init) => { byokBodies.push(JSON.parse(String(init?.body))); return new Response('event: done\ndata: {}\n\n'); },
  };
  const client = createAssistantTransportClient({ ports }, {});
  const transport = { ports, byokAbortControllers: new Map<string, AbortController>() };
  expect(buildLocalCliContextRef({ transport, input: { history, signal }, prompt: history[0]!.content }, {})).toEqual({ prompt: 'Connect [token removed]', coldStartContext: '## user\nConnect [token removed]', assistantMessageId: undefined, secretRedacted: true });
  expect(buildLocalCliContextRef({ transport, input: { history: [{ id: 'u', role: 'user', content: 'Explain [token removed]' }], signal }, prompt: 'Explain [token removed]' }, {})).toEqual({ prompt: 'Explain [token removed]', coldStartContext: '## user\nExplain [token removed]', assistantMessageId: undefined });
  await client.createAssistantTransport({ options: { getExecutionConfig: () => ({ mode: 'byok', byok: { providerId: 'p', protocol: 'anthropic', baseUrl: '/provider', apiKey: '', model: 'm' }, localCli: { agentId: 'a' } }) } }, {}).startRun({ history, signal }, handlers);
  expect(byokBodies[0]?.messages).toEqual([{ role: 'user', content: 'Connect [token removed]', secretRedacted: true }]);
  await client.createAssistantTransport({ options: { getAgUiEnabled: () => true } }, {}).startRun({ history, agentId: 'a', signal }, handlers);
  expect(agUiBodies[0]?.forwardedProps).toEqual({ agentId: 'a', secretRedacted: true });
  expect(history[0]?.content).toBe('Connect [token removed]');
});

it('replays earlier tool calls to a BYOK provider ahead of the newest user message', async () => {
  const bodies: Array<{ messages: Array<{ role: string; content: string }> }> = [];
  const ports: AssistantTransportPorts = {
    runsUrl: '/runs', byokTurnUrl: '/byok', byokRunIdPrefix: 'byok:', notices, mintId: () => 'id',
    projectPrompt: ({ prompt }) => prompt, projectInput: ({ input }) => input,
    bindRun: () => {}, runBinding: () => undefined, followRun: () => {},
    acceptRun: async () => { throw new Error('Expected the BYOK transport'); },
    agUi: createAgUiRunClient({ ports: {
      endpoint: '/ag-ui', runIdPrefix: 'ag:', customEventNames: { usage: 'usage', status: 'status', extensionPrefix: 'ext:' },
      mintId: () => 'id', createAgent: () => { throw new Error('Expected the BYOK transport'); },
    } }, {}),
    fetch: async (_url, init) => { bodies.push(JSON.parse(String(init?.body))); return new Response('event: done\ndata: {}\n\n'); },
  };
  const client = createAssistantTransportClient({ ports }, {});
  const toolHistory: ChatMessage[] = [
    { id: 'u1', role: 'user', content: 'Publish it' },
    { id: 'a1', role: 'assistant', content: 'Published.', events: [{ kind: 'tool_use', id: 't1', name: 'publish_page', input: {} }] },
    { id: 'u2', role: 'user', content: 'And now?' },
  ];
  await client.createAssistantTransport({ options: { getExecutionConfig: () => ({ mode: 'byok', byok: { providerId: 'p', protocol: 'anthropic', baseUrl: '/provider', apiKey: '', model: 'm' }, localCli: { agentId: 'a' } }) } }, {})
    .startRun({ history: toolHistory, signal: new AbortController().signal }, handlers);
  const messages = bodies[0]!.messages;
  expect(messages.slice(0, 2).map(message => message.content)).toEqual(['Publish it', 'Published.']);
  expect(messages[2]!.content).toMatch(/^## tool history\n[\s\S]*publish_page[\s\S]*\n\n## user\nAnd now\?$/);
});
