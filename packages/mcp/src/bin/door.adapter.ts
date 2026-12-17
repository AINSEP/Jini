import { checkDoorPermissions, doorRegistryFile, readDoorCapability } from '@jini-ai/core/contracts/runtime';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { JSONRPCMessageSchema } from '@modelcontextprotocol/sdk/types.js';

async function readRegistryRecord(args: string[]): Promise<string> {
  if (args.length !== 2 || args[0] !== '--app' || !args[1]) throw new Error('Missing app ID');
  const directory = join(homedir(), '.jini', 'doors');
  const path = join(directory, doorRegistryFile({ appId: args[1] }));
  checkDoorPermissions(await lstat(directory), true, process.getuid?.());
  // Platforms without O_NOFOLLOW still need a separate symlink check.
  if (!constants.O_NOFOLLOW) checkDoorPermissions(await lstat(path), false, process.getuid?.());
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  let record: string;
  try {
    checkDoorPermissions(await file.stat(), false, process.getuid?.());
    record = await file.readFile('utf8');
  } finally {
    await file.close();
  }
  return record;
}

/** The door uses stateless Streamable HTTP with JSON responses. Pin this client to
 * one launch so a restart cannot silently redirect a pending decision. */
export async function runDoor(args: string[], send: typeof fetch = fetch): Promise<void> {
  const record = await readRegistryRecord(args);
  const { url, token } = readDoorCapability(JSON.parse(record), pid => process.kill(pid, 0));
  const stdio = new StdioServerTransport();
  // EOF can follow the last frame immediately. Let in-flight replies drain.
  stdio.onmessage = async message => {
    try {
      const response = await send(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(75000),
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
