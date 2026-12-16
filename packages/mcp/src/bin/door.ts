import { discoverDoor } from '@jini-ai/sidecar';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { JSONRPCMessageSchema } from '@modelcontextprotocol/sdk/types.js';

/** The door uses stateless Streamable HTTP with JSON responses. Pin this client to
 * one launch so a restart cannot silently redirect a pending decision. */
export async function runDoor(args: string[]): Promise<void> {
  if (args.length !== 2 || args[0] !== '--app' || !args[1]) throw new Error('Missing app ID');
  const { url, token } = await discoverDoor({ appId: args[1] });
  const stdio = new StdioServerTransport();
  const controller = new AbortController();
  process.stdin.once('end', () => controller.abort());
  stdio.onmessage = async message => {
    try {
      const response = await fetch(url, {
        method: 'POST', redirect: 'error', signal: controller.signal,
        headers: {
          authorization: 'Bearer ' + token, 'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify(message),
      });
      if (!response.ok) throw new Error('Door unavailable');
      if (response.status !== 202) await stdio.send(JSONRPCMessageSchema.parse(await response.json()));
    } catch {
      if ('id' in message && 'method' in message) {
        await stdio.send({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'Door unavailable' } });
      }
    }
  };
  await stdio.start();
}
