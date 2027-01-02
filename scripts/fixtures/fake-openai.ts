import { createServer, type IncomingHttpHeaders } from 'node:http';
import { once } from 'node:events';

export interface ModelRequest {
  headers: IncomingHttpHeaders;
  path: string | undefined;
  body: {
    model: string;
    messages: Array<{ role: string; content: unknown }>;
    tools: Array<{ function: { name: string } }>;
  };
}

type Call = { name: string; arguments: Record<string, unknown> };
type Answer = { text: string | string[]; finish?: 'stop' | 'length' } | { commands: string[] } | { calls: Call[] } | { error: string; status?: number; code?: string };

export async function fakeOpenAI(answer: (step: number, request: ModelRequest) => Answer, report: (request: ModelRequest) => void) {
  let step = 0;
  const server = createServer((request, response) => {
    request.setEncoding('utf8');
    let body = '';
    request.on('data', (chunk: string) => { body += chunk; });
    request.on('end', () => {
      const captured = { headers: request.headers, path: request.url, body: JSON.parse(body) };
      report(captured);
      const reply = answer(step++, captured);
      if ('error' in reply) {
        response.writeHead(reply.status ?? 400, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: reply.error, code: reply.code } }));
        return;
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      const write = (delta: object, finish_reason: string | null, usage?: object) => {
        response.write(`data: ${JSON.stringify({
          id: 'test-completion', object: 'chat.completion.chunk', model: 'fake-model',
          choices: [{ index: 0, delta, finish_reason }], usage,
        })}\n\n`);
      };
      write({ role: 'assistant' }, null);
      if ('text' in reply) {
        for (const content of [reply.text].flat()) write({ content }, null);
      } else {
        const calls = 'calls' in reply ? reply.calls : reply.commands.map(command => ({ name: 'bash', arguments: { command } }));
        write({ tool_calls: calls.map((call, index) => ({
          index, id: `call_${index}`, type: 'function',
          function: { name: call.name, arguments: JSON.stringify(call.arguments) },
        })) }, null);
      }
      write({}, 'text' in reply ? reply.finish ?? 'stop' : 'tool_calls', { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 });
      response.end('data: [DONE]\n\n');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No HTTP address');
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  };
}
