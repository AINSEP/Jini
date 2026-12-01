import { describe, expect, it } from 'vitest';
import { createMcpIdleExitController } from '../client/client.js';
import { isAgentSlug, planAgentInstall, applyJsonInstall } from '../agent-install/install.js';
import { requireString, buildToolIndex, handleToolCall } from '../server/tool-protocol.js';

describe('object arguments and injected ports', () => {
  it('narrows the guarded argument object and preserves JSON install behavior', () => {
    const args = { value: 'cursor' };
    if (!isAgentSlug(args)) throw new Error('fixture slug must be valid');
    const plan = planAgentInstall({ slug: args.value, spec: { command: 'node', args: ['server.js'], env: {} }, ctx: { home: '/home', platform: 'linux', serverName: 'example' } });
    if (plan.kind !== 'json') throw new Error('cursor must use JSON');
    const installed = applyJsonInstall({ existingText: '{"other":true}', plan });
    expect(JSON.parse(installed)).toEqual({ other: true, mcpServers: { example: { command: 'node', args: ['server.js'], type: 'stdio' } } });
  });

  it('uses injected timers and cancels the host handle when disposed', () => {
    const scheduled: number[] = [];
    const cancelled: ReturnType<typeof setTimeout>[] = [];
    const handle = {} as ReturnType<typeof setTimeout>;
    const controller = createMcpIdleExitController({ idleMs: 123, onIdle: () => { throw new Error('must not fire'); } }, {
      timers: {
        schedule: ({ delayMs }) => { scheduled.push(delayMs); return handle; },
        cancel: ({ handle }) => { cancelled.push(handle); },
      },
    });
    controller.dispose({});
    expect(scheduled).toEqual([123]);
    expect(cancelled).toEqual([handle]);
  });

  it('uses the supplied environment for Windows install paths', () => {
    const plan = planAgentInstall({ slug: 'cline', spec: { command: 'node', args: [], env: {} }, ctx: { home: '/home', platform: 'win32', serverName: 'example' } }, { env: { APPDATA: '/host/appdata' } });
    if (plan.kind !== 'json') throw new Error('cline must use JSON');
    expect(plan.configPath).toBe('/host/appdata/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json');
  });

  it('returns a validated string and dispatches a single required handler object', async () => {
    const ctx = { baseUrl: 'https://example.test', fetchImpl: fetch };
    const tools = buildToolIndex({ tools: [{ name: 'echo', description: 'echo', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }, handler: ({ args, ctx: received }) => {
      expect(received).toEqual({ ...ctx, diagnosticToolIds: ['echo'] });
      return requireString({ value: args.text, name: 'text' });
    } }] });
    expect(await handleToolCall({ name: 'echo', tools, ctx }, { rawArgs: { text: 'hello' } })).toEqual({ content: [{ type: 'text', text: 'hello' }] });
  });
});
