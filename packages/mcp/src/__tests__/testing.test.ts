import { describe, expect, it } from 'vitest';
import { createCommandSurface, META_TOOLS } from '../index.js';
import { createMcpHttpHandler } from '../index.js';
import { assertCommandSurface, createCommandSurfaceFixture, scoreCommandSearch, type CommandSurfaceFixture } from '../testing.js';

describe('scoreCommandSearch', () => {
  const cases = [{ phrase: 'find a report', expectedId: 'a' }, { phrase: 'read a report', expectedId: 'c' },
    { phrase: 'share a report', expectedId: 'e' }, { phrase: 'print a report', expectedId: 'x' }] as const;

  it('asks for five hits per phrase and reports the ordered IDs, boundary ranks and misses', async () => {
    const ids = ['a', 'b', 'c', 'd', 'e'];
    const calls: unknown[] = [];
    const result = await scoreCommandSearch({ cases, search: async (query, options) => {
      calls.push([query, options]);
      return ids.map(id => ({ id }));
    } });
    expect(calls).toEqual(cases.map(({ phrase }) => [{ query: phrase }, { limit: 5 }]));
    expect(result).toEqual({ total: 4, top1: 1, top3: 2, top5: 3,
      cases: cases.map((entry, i) => ({ ...entry, ids, rank: [1, 3, 5, null][i] })) });
  });

  it('accepts synchronous empty hits and does not search an empty case list', async () => {
    const search = () => { throw new Error('Unexpected search'); };
    await expect(scoreCommandSearch({ cases: [], search })).resolves.toEqual({ total: 0, top1: 0, top3: 0, top5: 0, cases: [] });
    await expect(scoreCommandSearch({ cases: [cases[0]], search: () => [] })).resolves.toMatchObject({
      total: 1, top1: 0, top3: 0, top5: 0, cases: [{ ...cases[0], ids: [], rank: null }],
    });
  });

  it('fails on malformed results and transport errors instead of counting misses', async () => {
    for (const [hits, message] of [
      [{ isError: true }, 'Command search must return an array of hits.'],
      [[{ id: 42 }], 'Each command search hit must have a non-empty string id.'],
      [Array(1), 'Command search hit must be an object.'],
    ] as const) {
      await expect(scoreCommandSearch({ cases, search: () => hits as readonly { id: string }[] })).rejects.toThrow(message);
    }
    const error = new Error('connection lost');
    await expect(scoreCommandSearch({ cases, search: () => Promise.reject(error) })).rejects.toBe(error);
  });
});

function mount({ host }: CommandSurfaceFixture) {
  const surface = createCommandSurface(host);
  return { listTools: () => ({ tools: surface.tools }), call: surface.call };
}

describe('assertCommandSurface', () => {
  it('runs the generated in-process fixture when no subject is supplied', async () => {
    await expect(assertCommandSurface()).resolves.toBeUndefined();
  });

  it('checks the canonical startup list of an actual app surface without requiring fixture commands', async () => {
    const surface = createCommandSurface({ commands: [
      { id: 'inventory.count', description: 'Count visible inventory', input: { type: 'object' }, example: {} },
    ], dispatch: () => assertNeverDispatched() });
    const mounted = { tools: surface.tools, listTools() { return { tools: this.tools }; }, call: surface.call };
    await expect(assertCommandSurface(surface)).resolves.toBeUndefined();
    await expect(assertCommandSurface(mounted)).resolves.toBeUndefined();
  });

  it('exercises the fixture with the app context rather than a built-in principal shape', async () => {
    const context = { org: { id: 'org-1' }, flags: new Set(['allow-read']) };
    const fixture = createCommandSurfaceFixture({ context });
    expect(fixture.context).toBe(context);
    await expect(assertCommandSurface(({ host }) => {
      const surface = createCommandSurface(host);
      return { listTools: () => surface.tools, call: surface.call };
    }, { fixture })).resolves.toBeUndefined();
    expect(fixture.dispatches.map(call => call.context)).toEqual(Array(7).fill(context));
    expect(fixture.dispatches.every(call => call.context === context)).toBe(true);
  });

  it('refuses an extra startup tool even when every canonical name is present', async () => {
    await expect(assertCommandSurface(fixture => {
      const mounted = mount(fixture);
      return { ...mounted, listTools: () => {
        const { tools } = mounted.listTools();
        return [...tools, { name: 'invoke' }];
      } };
    })).rejects.toThrow(/canonical|unexpected/i);
  });

  it('checks an in-process surface with observable dispatches', async () => {
    const fixture = createCommandSurfaceFixture();
    await expect(assertCommandSurface(createCommandSurface(fixture.host), { fixture })).resolves.toBeUndefined();
    expect(fixture.dispatches.map(({ toolId }) => toolId)).toEqual([
      'fixture.read', 'fixture.bad-example', 'fixture.write', 'fixture.denied', 'fixture.hidden', 'fixture.refusal', 'fixture.batch',
    ]);
  });

  it('checks the startup contract of a pre-mounted surface without observing dispatches', async () => {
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

  it('rejects a mount that omits a registered command from discovery', async () => {
    await expect(assertCommandSurface(fixture => mount({ ...fixture, host: {
      ...fixture.host, commands: (fixture.host.commands as readonly { id: string; description: string; input: unknown }[])
        .filter(command => command.id !== 'fixture.hidden'),
    } }))).rejects.toThrow(/search omitted a registered command/i);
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

function assertNeverDispatched(): never {
  throw new Error('Canonical-only assertions must not dispatch an application command.');
}
