import { describe, expect, it, vi } from 'vitest';
import { createDaemonChatPaneProps } from '../create-daemon-chat-pane-props.js';
import { createDaemonRuntimeAccess } from '../create-daemon-runtime-access.js';

const answer = (status: number, body: unknown = {}) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

describe('createDaemonRuntimeAccess', () => {
  it.each([[200, true], [401, true], [403, true], [500, false], [503, false]])('reads health status %i as online=%s', async (status, online) => {
    const fetch = answer(status);
    await expect(createDaemonRuntimeAccess({ baseUrl: 'http://d/', fetch }).daemonOnline()).resolves.toBe(online);
    expect(fetch).toHaveBeenCalledWith('http://d/api/health', expect.anything());
  });

  it('reads a network failure as offline', async () => {
    const fetch = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    await expect(createDaemonRuntimeAccess({ baseUrl: '', fetch }).daemonOnline()).resolves.toBe(false);
  });

  it.each(['listAgents', 'rescanAgents'] as const)("keeps the server's text, code and request ID when %s fails", async (name) => {
    const fetch = answer(500, { error: { code: 'INTERNAL_ERROR', message: 'Scan crashed.', requestId: 'req-1' } });
    await expect(createDaemonRuntimeAccess({ baseUrl: '', fetch })[name]()).rejects.toMatchObject({
      message: 'Scan crashed. (INTERNAL_ERROR, request ID req-1)', code: 'INTERNAL_ERROR', status: 500, requestId: 'req-1',
    });
  });

  it('names the call and status when the failure has no readable body', async () => {
    const fetch = vi.fn(async () => new Response('<html>', { status: 502 }));
    await expect(createDaemonRuntimeAccess({ baseUrl: '', fetch }).listAgents()).rejects.toThrow('The daemon could not answer GET /api/agents (HTTP 502)');
  });

  it('rejects a 200 without an agent list, and accepts an empty one', async () => {
    const list = (body: string) => createDaemonRuntimeAccess({ baseUrl: '', fetch: vi.fn(async () => new Response(body)) }).listAgents();
    for (const body of ['{}', '<html>']) {
      await expect(list(body)).rejects.toThrow('GET /api/agents answered without an agent list (HTTP 200)');
    }
    await expect(list('{"agents":[]}')).resolves.toEqual([]);
  });
});

describe('createDaemonChatPaneProps', () => {
  it('defaults the two daemon-backed controls only', () => {
    const props = createDaemonChatPaneProps({ baseUrl: '' });
    expect(Object.keys(props).sort()).toEqual(['runtimeAccess', 'uploadAttachments']);
  });

  it('applies overrides and omits, recording what was omitted', () => {
    const uploadAttachments = vi.fn();
    const props = createDaemonChatPaneProps({ baseUrl: '' }, { overrides: { uploadAttachments }, omit: ['runtimeAccess', 'composerSlots'] });
    expect(props).toEqual({ uploadAttachments, omittedControls: ['runtimeAccess', 'composerSlots'] });
  });
});
