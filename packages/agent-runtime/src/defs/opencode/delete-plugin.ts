import { resolve } from 'node:path';
import { classifyDeleteShell, type NativeOperation } from '../../native-delete-policy.js';

export const OPENCODE_DELETE_ENDPOINT = 'JINI_OPENCODE_DELETE_ENDPOINT';
export const OPENCODE_DELETE_CREDENTIAL = 'JINI_OPENCODE_DELETE_CREDENTIAL';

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

async function sendDecisionRequest({ endpoint, credential, path, body }: {
  endpoint: string; credential: string; path: string; body?: { id: string; operation: NativeOperation };
}) {
  const result = await fetch(new URL(path, endpoint), {
    method: 'POST', redirect: 'error', headers: { authorization: `Bearer ${credential}`, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!result.ok) throw new Error('Delete approval unavailable');
  if (result.status === 204) return;
  const answer = await result.json() as { approved?: unknown; reason?: unknown } | null;
  if (answer?.approved !== true) throw new Error(typeof answer?.reason === 'string' ? answer.reason : 'Delete was not approved');
}

/** OpenCode awaits this hook before invoking a native tool. Ordinary calls stay inside the CLI. */
export default async function nativeDeletePlugin({ directory }: { directory: string }) {
  const endpoint = process.env[OPENCODE_DELETE_ENDPOINT];
  const credential = process.env[OPENCODE_DELETE_CREDENTIAL];
  if (!endpoint || !credential) throw new Error('Delete approval unavailable');
  await sendDecisionRequest({ endpoint, credential, path: '/ready' });
  return {
    'tool.execute.before': async ({ tool, callID }: { tool: string; callID: string }, { args }: { args: Record<string, unknown> }) => {
      const operation = deleteOperation(tool, args, directory);
      if (operation) await sendDecisionRequest({ endpoint, credential, path: '/delete', body: { id: callID, operation } });
    },
  };
}
