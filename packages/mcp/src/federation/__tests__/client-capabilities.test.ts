import { expect, test } from 'vitest';
import { connectMcpHttpSession } from '../adapter.http.js';
import { connectMcpStdioSession } from '../adapter.channel.js';
import { ScriptedMcpHttpExchange, ScriptedMcpStdioChannel } from '../testing/adapter.memory.js';
import { clientInfo, messages } from './fixtures.js';

const result = { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: clientInfo };
const configured = { roots: {}, experimental: { 'example/approval': { cards: true } } };

for (const clientCapabilities of [undefined, configured]) {
  const deps = { clientInfo, messages, requestTimeoutMs: 1000, clientCapabilities };
  test(`channel advertises exactly ${JSON.stringify(clientCapabilities)}`, async () => {
    const channel = new ScriptedMcpStdioChannel({ messages, respond: ({ message }) =>
      message.method === 'initialize' ? { jsonrpc: '2.0', id: message.id, result } : undefined });
    await connectMcpStdioSession({ ...deps, channel });
    expect(channel.sent[0]?.params?.capabilities).toEqual(clientCapabilities ?? {});
  });

  test(`HTTP advertises exactly ${JSON.stringify(clientCapabilities)}`, async () => {
    const exchange = new ScriptedMcpHttpExchange({ respond: ({ request }) =>
      request.message?.method === 'initialize' ? { body: { jsonrpc: '2.0', id: request.message.id, result } }
        : { status: 202, contentType: '', body: '' } });
    await connectMcpHttpSession({ ...deps, exchange, bearerToken: () => undefined, spec: { url: 'https://example.org/mcp', headers: {} } });
    expect(exchange.sent[0]?.message?.params?.capabilities).toEqual(clientCapabilities ?? {});
  });
}
