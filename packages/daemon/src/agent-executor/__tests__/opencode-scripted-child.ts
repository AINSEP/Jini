/** A scripted OpenCode child: it speaks ACP or `run --format json`, reads the host's tools and the
 * delete approval hook from its spawn environment as OpenCode does, and records what it saw. */
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { requestLoopbackHttp } from '@jini-ai/platform/net';
import type { McpHttpEndpoint } from '../contracts.js';

type Frame = Record<string, any>;

interface ScriptedTurn {
  readonly model?: string | undefined;
  /** The run a stdio tool server was configured for, or the status an HTTP tool call got. */
  readonly tool: string | number | undefined;
  readonly session: 'new' | 'load';
  readonly sessionId: string;
}

export interface ScriptedOpenCode {
  readonly environments: NodeJS.ProcessEnv[];
  readonly turns: ScriptedTurn[];
  readonly spawn: (command: string, args: readonly string[], options: { env: NodeJS.ProcessEnv }) => any;
}

/** A tool endpoint of one run, closed by the executor when that run ends. */
export async function toolEndpoint(): Promise<McpHttpEndpoint> {
  const token = randomUUID();
  const server = createServer((request, response) => {
    response.writeHead(request.headers.authorization === `Bearer ${token}` ? 200 : 401).end('{}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, token,
    close: async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } };
}

const inlineConfig = (env: NodeJS.ProcessEnv): Frame => JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? '{}');

/** What the staged plugin does when OpenCode loads it: report ready to its endpoint. */
async function loadHook(env: NodeJS.ProcessEnv): Promise<void> {
  const [entry] = (inlineConfig(env).plugin ?? []).slice(-1);
  if (!entry) return;
  const source = await readFile(fileURLToPath(entry), 'utf8');
  const { endpoint, credential } = JSON.parse(/^const JINI_DELETE_SETTINGS = (\{.*\});$/m.exec(source)![1]!);
  await requestLoopbackHttp({ url: new URL('/ready', endpoint).href, method: 'POST', headers: { authorization: `Bearer ${credential}` } });
}

async function callTool(env: NodeJS.ProcessEnv): Promise<ScriptedTurn['tool']> {
  const server = inlineConfig(env).mcp?.jini;
  if (!server) return undefined;
  if (server.type === 'local') return server.environment.JINI_RUN_ID;
  return (await requestLoopbackHttp({ url: server.url, method: 'POST', headers: server.headers })).status;
}

function child() {
  const diagnostics = new PassThrough();
  const process = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: diagnostics, diagnostics,
    exitCode: null as number | null, signalCode: null, killed: false,
    exit(code: number) {
      if (process.exitCode !== null) return;
      process.exitCode = code;
      process.stdout.end();
      diagnostics.end();
      setImmediate(() => { process.emit('exit', code, null); process.emit('close', code, null); });
    },
    kill() { process.exit(0); return true; },
  });
  queueMicrotask(() => process.emit('spawn'));
  return process;
}

type Child = ReturnType<typeof child>;

function lines(stream: PassThrough, onLine: (line: string) => void) {
  let buffered = '';
  stream.on('data', chunk => {
    const parts = (buffered + chunk).split('\n');
    buffered = parts.pop()!;
    for (const line of parts) if (line) onLine(line);
  });
}

function acpConversation(process: Child, env: NodeJS.ProcessEnv, turns: ScriptedTurn[], work: Work, controls: boolean | 'ignore' | 'reject', fault?: Fault, promptFault?: Fault) {
  let model = 'provider/paid';
  const available = () => controls ? { models: { currentModelId: model, availableModels: [{ modelId: model }] } } : {};
  const send = (frame: Frame) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n');
  let session: Pick<ScriptedTurn, 'session' | 'sessionId'> = { session: 'new', sessionId: '' };
  const answers: Record<string, (frame: Frame) => Promise<Frame> | Frame> = {
    initialize: () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true } }),
    'session/new': () => { session = { session: 'new', sessionId: randomUUID() }; return { sessionId: session.sessionId, ...available() }; },
    'session/load': frame => { session = { session: 'load', sessionId: frame.params.sessionId }; return available(); },
    'session/set_model': frame => {
      if (controls !== 'ignore') model = frame.params.modelId;
      return available();
    },
    'session/prompt': async () => {
      turns.push({ tool: await callTool(env), model, ...session });
      await work(env);
      send({ method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', text: 'done' } } });
      return { stopReason: 'end_turn' };
    },
  };
  lines(process.stdin, line => {
    const frame = JSON.parse(line) as Frame;
    if (frame.id === undefined || !frame.method) return;
    if (frame.method === 'session/prompt' && promptFault?.(process, model, frame.id)) return;
    if (frame.method === 'session/set_model' && fault?.(process, frame.params.modelId, frame.id)) return;
    if (frame.method === 'session/set_model' && controls === 'reject') {
      send({ id: frame.id, error: { code: -32601, message: 'Method not found' } });
      return;
    }
    void Promise.resolve(answers[frame.method]?.(frame) ?? {}).then(result => send({ id: frame.id, result }));
  });
}

/** What the model does with the CLI's native tools during one turn. */
type Work = (env: NodeJS.ProcessEnv) => Promise<void>;

/** `loadsHook: false` is a CLI that skipped the plugin; it still answers and exits cleanly. `load`
 * replaces the plugin loading, and `work` runs inside each turn. */
type Fault = (child: Child, model: string, rpcId?: number) => boolean;
export function scriptedOpenCode({ fault, promptFault, controls = true, loadsHook = true, exitCode = 0, load = loadHook, work = async () => {} }: {
  fault?: Fault; promptFault?: Fault; controls?: boolean | 'ignore' | 'reject'; loadsHook?: boolean; exitCode?: number; load?: Work; work?: Work;
} = {}): ScriptedOpenCode {
  const environments: NodeJS.ProcessEnv[] = [];
  const turns: ScriptedTurn[] = [];
  const run = async (process: Child, env: NodeJS.ProcessEnv, args: readonly string[]) => {
    const model = args.includes('-m') ? args[args.indexOf('-m') + 1] : undefined;
    if (model && fault?.(process, model)) return;
    const resume = args.includes('-s') ? args[args.indexOf('-s') + 1] : undefined;
    turns.push({ tool: await callTool(env), model, session: resume ? 'load' : 'new', sessionId: resume ?? 'run-session' });
    await work(env);
    if (model) {
      const [providerID, modelID] = model.split('/');
      process.stdout.write(JSON.stringify({ type: 'message.updated', properties: { info: { role: 'assistant', providerID, modelID } } }) + '\n');
    }
    process.stdout.write(JSON.stringify({ type: 'text', sessionID: 'run-session', part: { type: 'text', text: 'done' } }) + '\n');
    process.exit(exitCode);
  };
  return { environments, turns, spawn: (_command, args, { env }) => {
    const process = child();
    environments.push(env);
    const loaded = loadsHook ? load(env) : Promise.resolve();
    // A real CLI loads its plugins before it reads a request.
    if (args.includes('acp')) void loaded.then(() => acpConversation(process, env, turns, work, controls, fault, promptFault));
    else process.stdin.on('end', () => void loaded.then(() => run(process, env, args))).resume();
    return process;
  } };
}
