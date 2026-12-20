import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { privateDirectory, ticketName, type Ticket } from './ticket.js';

interface Command { path: string; body?: unknown }

function command(argv: readonly string[]): Command {
  const [verb, step, name] = argv;
  if (verb === 'next' && argv.length === 1) return { path: '/next' };
  if (!step || !/^[\da-f-]{36}$/u.test(step)) throw new Error('invalid_step');
  switch (verb) {
    case 'result':
      if (argv.length === 2) return { path: '/result/' + step };
      break;
    case 'reply':
      if (argv.length === 3) return { path: '/reply', body: { step, text: name } };
      break;
    case 'tool':
      return toolCommand(step, argv.slice(2));
  }
  throw new Error('invalid_command');
}

function toolCommand(step: string, [name, json, text, extra]: readonly string[]): Command {
  if (!name || !json || extra !== undefined) throw new Error('invalid_command');
  return { path: '/reply', body: { step, text, calls: [{ name, input: JSON.parse(json) }] } };
}

async function findTicket(dir: string, runId: string | undefined, signal: AbortSignal): Promise<Ticket> {
  const target = runId ? ticketName(runId) : undefined;
  while (true) {
    signal.throwIfAborted();
    const files = (await readdir(dir)).filter(file => target ? file === target : /^[a-f0-9]{64}\.json$/u.test(file));
    if (files.length > 1) throw new Error('set_JINI_DRIVER_RUN_ID');
    if (files[0]) return JSON.parse(await readFile(join(dir, files[0]), 'utf8'));
    await delay(100, undefined, { signal });
  }
}

/** Read the private rendezvous file, never a URL or secret from the command line. */
export async function driverCommand(argv: readonly string[], env: NodeJS.ProcessEnv, fetcher: typeof fetch = fetch) {
  const { path, body } = command(argv);
  const signal = AbortSignal.timeout(30_000);
  const { port, token } = await findTicket(await privateDirectory(env), env.JINI_DRIVER_RUN_ID, signal);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[a-f0-9]{64}$/u.test(token)) throw new Error('invalid_ticket');
  const response = await fetcher('http://127.0.0.1:' + port + path, {
    signal, redirect: 'error', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
  });
  return { ok: response.ok, value: await response.json() };
}
