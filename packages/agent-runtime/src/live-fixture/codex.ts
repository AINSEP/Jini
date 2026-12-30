import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import type { LiveFixtureOperation, LiveFixtureReply } from './types.js';
import { applyOperation, asFrame, cliProbe, fixtureCommand, fixtureReplies, readStdio, send, type Frame } from './stdio.js';

const model = 'gpt-5.4';

function itemDetails(operation: LiveFixtureOperation, cwd: string) {
  if (operation.kind === 'delete' && operation.via === 'native') {
    return { type: 'fileChange', changes: [{ kind: { type: 'delete' }, path: resolve(cwd, operation.path) }] };
  }
  return { type: 'commandExecution', command: fixtureCommand(operation), cwd };
}

const probeResponses: Record<string, Frame> = {
  initialize: { userAgent: 'codex_cli/0.200.0' },
  'account/read': { account: { type: 'apiKey' }, requiresOpenaiAuth: false },
  'config/read': { config: {}, origins: {} },
  'model/list': { data: [{ id: model, model, displayName: model, isDefault: true, hidden: false }], nextCursor: null },
  'plugin/list': { marketplaces: [] },
};

class CodexFixture {
  private readonly nextReply: ReturnType<typeof fixtureReplies>;
  private threadId: string = randomUUID();
  private cwd = process.cwd();
  private turn: { id: string; reply: LiveFixtureReply; index: number; pending?: Frame } | undefined;

  constructor(script: string | undefined) { this.nextReply = fixtureReplies(script); }

  private notify(method: string, params: Frame) {
    send({ method, params: { ...params, threadId: this.threadId, turnId: this.turn?.id } });
  }
  private finish(status: 'completed' | 'interrupted') {
    if (!this.turn) return;
    if (status === 'completed') {
      const id = randomUUID();
      this.notify('item/agentMessage/delta', { itemId: id, delta: this.turn.reply.text });
      this.notify('item/completed', { item: { id, type: 'agentMessage', text: this.turn.reply.text } });
      this.notify('thread/tokenUsage/updated', {
        tokenUsage: { total: { inputTokens: 3, outputTokens: 2, totalTokens: 5 }, last: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } },
      });
    }
    this.notify('turn/completed', { turn: { id: this.turn.id, status } });
    this.turn = undefined;
  }
  private advance() {
    if (!this.turn) return;
    const operation = this.turn.reply.operations?.[this.turn.index];
    if (!operation) { this.finish('completed'); return; }
    const item = { id: randomUUID(), ...itemDetails(operation, this.cwd), status: 'inProgress' };
    this.turn.pending = item;
    this.notify('item/started', { item });
    send({ id: item.id, method: `item/${item.type}/requestApproval`,
      params: { threadId: this.threadId, turnId: this.turn.id, itemId: item.id, cwd: this.cwd } });
  }
  private async completeTool(frame: Frame) {
    if (!this.turn?.pending || frame.id !== this.turn.pending.id) return;
    const operation = this.turn.reply.operations?.[this.turn.index];
    if (!operation) return;
    const response = await applyOperation(operation, asFrame(frame.result).decision === 'accept', this.cwd);
    this.notify('item/completed', { item: { ...this.turn.pending, status: response.error ? 'failed' : 'completed',
      aggregatedOutput: response.text, exitCode: response.error ? 1 : 0 } });
    this.turn.index++;
    this.advance();
  }
  private openThread(frame: Frame, params: Frame) {
    if (typeof params.threadId === 'string') this.threadId = params.threadId;
    if (typeof params.cwd === 'string') this.cwd = params.cwd;
    send({ id: frame.id, result: { thread: { id: this.threadId }, sandbox: { type: 'workspaceWrite' },
      model, approvalPolicy: params.approvalPolicy ?? 'on-request' } });
  }
  private startTurn(frame: Frame) {
    this.turn = { id: randomUUID(), reply: this.nextReply(), index: 0 };
    send({ id: frame.id, result: { turn: { id: this.turn.id, status: 'inProgress' } } });
    this.notify('turn/started', { turn: { id: this.turn.id, status: 'inProgress' } });
    this.advance();
  }

  async receive(frame: Frame): Promise<void> {
    const method = frame.method;
    if (method === undefined) {
      await this.completeTool(frame);
      return;
    }
    if (typeof method !== 'string' || method === 'initialized') return;
    this.receiveMethod(frame, method);
  }

  private receiveMethod(frame: Frame, method: string) {
    const result = Object.hasOwn(probeResponses, method) ? probeResponses[method] : undefined;
    if (result) { send({ id: frame.id, result }); return; }
    switch (method) {
      case 'thread/start':
      case 'thread/resume': this.openThread(frame, asFrame(frame.params)); break;
      case 'turn/interrupt':
        send({ id: frame.id, result: {} });
        this.finish('interrupted');
        break;
      case 'turn/start': this.startTurn(frame); break;
      default:
        if (frame.id !== undefined) send({ id: frame.id, error: { code: -32601, message: 'Fixture method not implemented.' } });
    }
  }
}

export async function runCodexFixture(args: readonly string[], script: string | undefined) {
  if (cliProbe('codex', args)) return;
  if (!args.includes('app-server')) throw new Error('Use the fixture with the live Codex app-server transport.');
  const fixture = new CodexFixture(script);
  await readStdio(frame => fixture.receive(frame));
}
