import { request, type IncomingMessage } from 'node:http';
import { resolve } from 'node:path';
import { classifyDeleteShell, type NativeOperation } from '../../native-delete-policy.js';

function shellDelete(command: unknown, directory: string, workdir: unknown): NativeOperation | undefined {
  if (typeof command !== 'string' || classifyDeleteShell(command).mode === 'pass') return;
  const cwd = typeof workdir === 'string' ? resolve(directory, workdir) : directory;
  return { kind: 'shell', command, cwd };
}

function patchDelete(patchText: unknown, directory: string): NativeOperation | undefined {
  if (typeof patchText !== 'string') return;
  const lines = patchText.trim().split(/\r?\n/);
  const start = lines.findIndex(line => line.trim() === '*** Begin Patch');
  const end = lines.findIndex(line => line.trim() === '*** End Patch');
  if (start < 0 || end <= start) return;
  const paths = lines.slice(start + 1, end).flatMap(line => {
    // OpenCode accepts the directive immediately after the colon or with surrounding whitespace.
    const path = /^\*\*\* Delete File:(.*)$/.exec(line)?.[1]?.trim();
    return path ? [resolve(directory, path)] : [];
  });
  if (paths.length) return { kind: 'native', tool: 'apply_patch', paths };
}

function deleteOperation(tool: string, args: Record<string, unknown>, directory: string) {
  if (tool === 'bash' || tool === 'shell') return shellDelete(args.command, directory, args.workdir);
  if (tool === 'apply_patch') return patchDelete(args.patchText, directory);
}

async function readDecision(response: IncomingMessage) {
  if (response.statusCode === 204) { response.resume(); return; }
  if (response.statusCode !== 200) { response.resume(); throw new Error('Delete approval unavailable'); }
  const chunks: Buffer[] = [];
  for await (const chunk of response) chunks.push(chunk);
  const answer = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { approved?: unknown; reason?: unknown } | null;
  if (answer?.approved !== true) throw new Error(typeof answer?.reason === 'string' ? answer.reason : 'Delete was not approved');
}

function sendDecisionRequest({ endpoint, credential, path, body }: {
  endpoint: URL; credential: string; path: string; body?: { id: string; operation: NativeOperation };
}) {
  return new Promise<void>((resolveDecision, rejectDecision) => {
    // A fresh agent keeps the loopback credential out of OpenCode's configured outbound proxy.
    const call = request(new URL(path, endpoint), { method: 'POST', agent: false,
      headers: { authorization: `Bearer ${credential}`, 'content-type': 'application/json' } },
    response => { void readDecision(response).then(resolveDecision, rejectDecision); });
    call.once('error', rejectDecision);
    call.end(body ? JSON.stringify(body) : undefined);
  });
}

/** OpenCode and its forks await this hook before invoking a native tool. Ordinary calls stay inside the CLI. */
export default async function nativeDeletePlugin({ directory }: { directory: string }, {
  endpoint: endpointValue, credential,
}: { endpoint: string; credential: string }) {
  if (!endpointValue || !credential) throw new Error('Delete approval unavailable');
  const endpoint = new URL(endpointValue);
  if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1') throw new Error('Delete approval unavailable');
  await sendDecisionRequest({ endpoint, credential, path: '/ready' });
  return {
    'tool.execute.before': async ({ tool, callID }: { tool: string; callID: string },
      output: { args: Record<string, unknown>; cancel?: boolean; cancelReason?: string }) => {
      const operation = deleteOperation(tool, output.args, directory);
      if (!operation) return;
      try {
        await sendDecisionRequest({ endpoint, credential, path: '/delete', body: { id: callID, operation } });
      } catch (error) {
        // OpenCode and Kilo stop on the throw. MiMo Code documents these two fields, so set both.
        output.cancel = true;
        output.cancelReason = error instanceof Error ? error.message : 'Delete approval unavailable';
        throw error;
      }
    },
  };
}
