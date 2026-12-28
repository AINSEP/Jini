import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { expect, it, vi } from 'vitest';
import { adaptSdkTransport } from '../adapters/sdk-transport.js';
import { assembleRunToolHost } from '../run-tool-host.js';
import { createMcpToolServer } from '../tool-server.js';

it('starts a real MCP session with only the schema-backed tool from batch discovery', async () => {
  const ids = ['a', 'g'];
  const inputSchema = { type: 'object' };
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(input, init);
    expect(request.url).toBe('http://daemon.invalid/api/tools/describe-batch');
    expect(request.method).toBe('POST');
    expect(request.headers.get('authorization')).toBe('Bearer callback');
    expect(await request.json()).toEqual({ ids });
    return Response.json({ descriptors: [{ id: 'a', inputSchema }, { id: 'g' }] });
  });
  const host = await assembleRunToolHost({ runId: 'run', resolveBaseUrl: () => 'http://daemon.invalid' }, {
    batchToolDescriptors: true, credential: 'callback', fetchImpl, startupToolIds: ids,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'startup-batch-test', version: '1.0.0' });
  const server = createMcpToolServer(host.required, { ...host.options, resultPaging: false });
  try {
    await server.run({ transport: adaptSdkTransport({ transport: serverTransport }) });
    await client.connect(clientTransport);
    const listed = (await client.listTools()).tools;
    const builtIns = new Set(host.required.tools.map(tool => tool.name));
    const published = listed.filter(tool => !builtIns.has(tool.name));
    expect(published.map(tool => tool.name)).toEqual(['a']);
    expect(published[0]?.inputSchema).toEqual(inputSchema);
    const legacyGateway = { type: 'object', properties: {
      toolId: { type: 'string', description: 'Jini registry tool id to invoke. Required.' },
      input: { type: 'object', additionalProperties: true,
        description: 'JSON object of input fields for the tool. Optional; omit for a tool that takes no input. Must be an object, not a JSON-encoded string.' },
    }, required: ['toolId'], additionalProperties: false };
    for (const name of ['execute_delegated_tool', 'execute_readonly_delegated_tool']) {
      const schema = listed.find(tool => tool.name === name)?.inputSchema;
      expect(schema?.properties?.operationId).toMatchObject({ type: 'string' });
      expect(schema?.properties?.input).toMatchObject({ type: 'object' });
      expect(schema?.required).toEqual(['toolId']);
      expect(schema?.properties?.assistantApproval).toMatchObject({
        type: 'object', additionalProperties: false,
        properties: {
          title: { type: 'string', maxLength: 300 },
          explanation: { type: 'string', maxLength: 512 },
        },
      });
      expect(Buffer.byteLength(JSON.stringify(schema))).toBeLessThanOrEqual(Buffer.byteLength(JSON.stringify(legacyGateway)));
    }
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  } finally {
    await client.close();
    await serverTransport.close();
  }
});
