/** Minimal stdio MCP client for `cua-driver mcp`. Any protocol surprise closes the driver. */
import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface, type Interface } from 'node:readline';

export type CuaOptions = {
  env: NodeJS.ProcessEnv;
  /** Path to the driver binary. Defaults to the one on PATH. */
  command?: string | undefined;
  /** Name sent to the driver as the MCP client. */
  clientName?: string;
  /** Replaces the message for a driver that is already gone, e.g. with host install instructions. */
  unavailableMessage?: string;
};

export type CuaResult = {
  data: Record<string, unknown>;
  content: { type?: string; mimeType?: string; data?: unknown }[];
};

type Pending = { resolve: (result: unknown) => void; reject: (error: Error) => void };
type ToolResponse = {
  isError?: boolean;
  structuredContent?: Record<string, unknown> & { execution_state?: string; effect?: string };
  content?: CuaResult['content'];
};

const unavailable = 'Cua Driver is unavailable. Install it and add it to the PATH of the host application.';

function verified(response: ToolResponse | null | undefined): response is ToolResponse {
  if (!response || response.isError) return false;
  const { execution_state: state = '', effect = '' } = response.structuredContent ?? {};
  return !['refused', 'unknown'].includes(state) && !['refused', 'partial', 'unverifiable', 'no_effect'].includes(effect);
}

class CuaClient {
  private readonly options: CuaOptions;
  private readonly child: ChildProcess;
  private readonly lines: Interface;
  private readonly pending = new Map<number, Pending>();
  private serial = 0;
  private closed = false;
  private ready: Promise<Set<string>> | undefined;

  constructor(options: CuaOptions) {
    this.options = options;
    const command = options.command ?? (process.platform === 'win32' ? 'cua-driver.exe' : 'cua-driver');
    this.child = spawn(command, ['mcp'], { env: options.env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    this.lines = createInterface({ input: this.child.stdout! });
    const close = () => this.close();
    this.child.on('error', close);
    this.child.on('exit', close);
    this.child.stdin!.on('error', close);
    this.lines.on('close', close);
    this.lines.on('line', (line) => this.receive(line));
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.lines.close();
    this.child.stdin!.destroy();
    this.child.kill();
    for (const { reject } of this.pending.values()) reject(new Error('Cua Driver disconnected. Check its installation and desktop permissions.'));
    this.pending.clear();
  }

  private receive(line: string) {
    if (line.length > 8_000_000) return this.close();
    let response: { id?: number; error?: unknown; result?: unknown } | null;
    try { response = JSON.parse(line) as typeof response; } catch { return this.close(); }
    if (!response || typeof response !== 'object') return this.close();
    const request = this.pending.get(response.id!);
    if (!request) return;
    this.pending.delete(response.id!);
    if (response.error) request.reject(new Error('Cua Driver rejected the request.'));
    else request.resolve(response.result);
  }

  private send(message: Record<string, unknown>) {
    this.child.stdin!.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  }

  private request(method: string, params: unknown, signal: AbortSignal): Promise<unknown> {
    signal.throwIfAborted();
    if (this.closed) throw new Error(this.options.unavailableMessage ?? unavailable);
    const id = ++this.serial;
    const abort = () => {
      if (!this.closed) this.send({ method: 'notifications/cancelled', params: { requestId: id, reason: 'Control stopped' } });
      this.close();
    };
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      deadline.addEventListener('abort', abort, { once: true });
      this.send({ id, method, params });
    }).finally(() => deadline.removeEventListener('abort', abort));
  }

  private async initialize(signal: AbortSignal) {
    const result = await this.request('initialize', { protocolVersion: '2025-06-18', capabilities: {},
      clientInfo: { name: this.options.clientName ?? 'jini-computer-use', version: '1.0.0' } }, signal) as
      { serverInfo?: { name?: string }; capabilities?: { tools?: unknown } } | undefined;
    if (result?.serverInfo?.name !== 'cua-driver' || !result.capabilities?.tools) {
      this.close();
      throw new Error('The installed Cua Driver has an unsupported MCP interface.');
    }
    this.send({ method: 'notifications/initialized' });
    const inventory = await this.request('tools/list', {}, signal) as { tools?: { name: string }[] } | undefined;
    return new Set(inventory?.tools?.map(({ name }) => name));
  }

  async call(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<CuaResult> {
    const tools = await (this.ready ??= this.initialize(signal));
    if (!tools.has(name)) throw new Error('This Cua Driver version is missing a required tool. Update the driver.');
    const response = await this.request('tools/call', { name, arguments: args }, signal) as ToolResponse | undefined;
    if (!verified(response)) throw new Error('Cua Driver could not verify this request.');
    return { data: response.structuredContent ?? {}, content: response.content ?? [] };
  }
}

export type CuaCall = (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<CuaResult>;

export function openCuaClient(options: CuaOptions): { call: CuaCall; close: () => void } {
  const client = new CuaClient(options);
  return { call: (name, args, signal) => client.call(name, args, signal), close: () => client.close() };
}
