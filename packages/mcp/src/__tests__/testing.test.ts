import { describe, expect, it } from 'vitest';
import { createCommandSurface, META_TOOLS } from '../index.js';
import { createMcpHttpHandler } from '../index.js';
import { assertCommandSurface, createCommandSurfaceFixture, type CommandSurfaceFixture } from '../testing.js';

function mount({ host }: CommandSurfaceFixture) {
  const surface = createCommandSurface(host);
  return { listTools: () => ({ tools: surface.tools }), call: surface.call };
}

describe('assertCommandSurface', () => {
  it('checks an in-process surface with observable dispatches', async () => {
    const fixture = createCommandSurfaceFixture();
    await expect(assertCommandSurface(createCommandSurface(fixture.host), { fixture })).resolves.toBeUndefined();
    expect(fixture.dispatches.map(({ toolId }) => toolId)).toEqual([
      'fixture.read', 'fixture.write', 'fixture.refusal', 'fixture.batch',
    ]);
  });

  it('checks pre-mounted surfaces without observing their dispatches', async () => {
    const fixture = createCommandSurfaceFixture();
    await expect(assertCommandSurface(createCommandSurface(fixture.host))).resolves.toBeUndefined();
  });

  it('checks an async fixture mount through real MCP HTTP tools/list and tools/call', async () => {
    await expect(assertCommandSurface(async ({ host, context }) => {
      const handler = createMcpHttpHandler(createCommandSurface(host), { resolveContext: () => context });
      let id = 0;
      async function rpc(method: string, params?: Record<string, unknown>) {
        const response = await handler(new Request('https://fixture.test/mcp', {
          method: 'POST',
          headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json',
            'mcp-protocol-version': '2025-11-25' },
          body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
        }));
        expect(response.status).toBe(200);
        const body = await response.json();
        expect(body).not.toHaveProperty('error');
        return body.result;
      }
      await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'conformance', version: '1' } });
      return {
        listTools: () => rpc('tools/list'),
        call: ({ name, input }) => rpc('tools/call', { name, arguments: input }),
      };
    })).resolves.toBeUndefined();
  });

  it('checks a provider mount that exposes only model-visible text', async () => {
    await expect(assertCommandSurface(({ host }) => {
      const surface = createCommandSurface(host);
      return { listTools: () => surface.providerTools.map(({ id }) => ({ name: id })), call: surface.executeTool };
    })).resolves.toBeUndefined();
  });

  it('rejects a mount that loses input signatures from search', async () => {
    await expect(assertCommandSurface(fixture => {
      const mounted = mount(fixture);
      return { ...mounted, call: (request, options) => request.name === META_TOOLS.search
        ? { content: [{ type: 'text', text: '[{"id":"fixture.read"}]' }] }
        : mounted.call(request, options) };
    })).rejects.toThrow(/inputSignature/);
  });

  it('explains when a mount emits only image content for catalog search', async () => {
    await expect(assertCommandSurface(fixture => {
      const mounted = mount(fixture);
      return { ...mounted, call: (request, options) => request.name === META_TOOLS.search
        ? { content: [{ type: 'image', mimeType: 'image/png', data: 'pixels' }] }
        : mounted.call(request, options) };
    })).rejects.toThrow('Fixture search must be model-visible JSON.');
  });

  it('rejects a mount that strips recovery from model-visible text', async () => {
    await expect(assertCommandSurface(fixture => {
      const mounted = mount(fixture);
      return { ...mounted, call: async (request, options) => {
        const result = await mounted.call(request, options);
        return result.structuredContent?.stage === 'invalid_command_arguments'
          ? { ...result, content: [{ type: 'text', text: 'Invalid input' }] }
          : result;
      } };
    })).rejects.toThrow(/recovery/i);
  });

  it('rejects a mount that leaks a denied command in discovery', async () => {
    await expect(assertCommandSurface(fixture => mount({ ...fixture, host: { ...fixture.host, admit: () => true } })))
      .rejects.toThrow(/search disclosed the hidden command/i);
  });

  it('detects an accidental dispatch before the model corrects invalid input', async () => {
    await expect(assertCommandSurface(fixture => {
      const mounted = mount(fixture);
      return { ...mounted, call: async (request, options) => {
        const result = await mounted.call(request, options);
        if (result.structuredContent?.stage === 'invalid_command_arguments') {
          await mounted.call({ name: META_TOOLS.execute,
            input: { toolId: 'fixture.read', input: { recordId: 'fixture-record', limit: 1 } } }, options);
        }
        return result;
      } };
    })).rejects.toThrow(/host dispatches/i);
  });

  it('rejects a mount that strips a partial batch error bit', async () => {
    await expect(assertCommandSurface(fixture => {
      const mounted = mount(fixture);
      return { ...mounted, call: async (request, options) => {
        const result = await mounted.call(request, options);
        return request.input?.toolId === 'fixture.batch' ? { ...result, isError: false } : result;
      } };
    })).rejects.toThrow(/partial batch/i);
  });
});
