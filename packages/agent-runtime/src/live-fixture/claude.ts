import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import type { LiveFixtureOperation, LiveFixtureReply } from './types.js';
import { applyOperation, asFrame, cliProbe, fixtureCommand, fixtureReplies, readStdio, send, type Frame } from './stdio.js';

const model = 'claude-sonnet-4-6';

function operationDetails(operation: LiveFixtureOperation, cwd: string) {
  if (operation.kind === 'delete' && operation.via === 'native') {
    return { name: 'DeleteFile', input: { file_path: resolve(cwd, operation.path) } };
  }
  return { name: 'Bash', input: { command: fixtureCommand(operation), cwd } };
}

class ClaudeFixture {
  private readonly cwd = process.cwd();
  private readonly nextReply: ReturnType<typeof fixtureReplies>;
  private turn: { reply: LiveFixtureReply; index: number; pending?: string } | undefined;
  private ownerHook: string | undefined;

  constructor(private readonly sessionId: string, script: string | undefined) {
    this.nextReply = fixtureReplies(script);
  }

  private assistant(content: Frame[], reason: string) {
    send({ type: 'assistant', session_id: this.sessionId, message: {
      id: randomUUID(), role: 'assistant', model, content, stop_reason: reason, usage: { input_tokens: 3, output_tokens: 2 },
    } });
  }
  private finish(interrupted = false) {
    if (!this.turn) return;
    if (!interrupted) this.assistant([{ type: 'text', text: this.turn.reply.text }], 'end_turn');
    send({ type: 'result', session_id: this.sessionId, subtype: interrupted ? 'error_during_execution' : 'success',
      is_error: interrupted, usage: { input_tokens: 3, output_tokens: 2 }, total_cost_usd: 0 });
    this.turn = undefined;
  }
  private advance() {
    if (!this.turn) return;
    const operation = this.turn.reply.operations?.[this.turn.index];
    if (!operation) { this.finish(); return; }
    const { name, input } = operationDetails(operation, this.cwd);
    const id = randomUUID();
    this.turn.pending = id;
    this.assistant([{ type: 'tool_use', id, name, input }], 'tool_use');
    send({ type: 'control_request', request_id: id, request: {
      subtype: 'hook_callback', callback_id: this.ownerHook, tool_use_id: id,
      input: { hook_event_name: 'PreToolUse', tool_name: name, tool_input: input, tool_use_id: id, cwd: this.cwd },
    } });
  }
  private control(frame: Frame) {
    const request = asFrame(frame.request);
    if (request.subtype === 'initialize') {
      const use = asFrame(request.hooks).PreToolUse;
      const ids = Array.isArray(use) ? asFrame(use[0]).hookCallbackIds : undefined;
      this.ownerHook = Array.isArray(ids) && typeof ids[0] === 'string' ? ids[0] : undefined;
    }
    send({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id,
      response: { models: [{ value: model, displayName: model, description: 'Fixture model' }], errors: {} } } });
    if (request.subtype === 'interrupt') this.finish(true);
  }
  private async completeTool(frame: Frame) {
    const response = asFrame(frame.response);
    if (!this.turn?.pending || response.request_id !== this.turn.pending) return;
    const operation = this.turn.reply.operations?.[this.turn.index];
    if (!operation) return;
    const output = asFrame(asFrame(response.response).hookSpecificOutput);
    const result = await applyOperation(operation, response.subtype === 'success' && output.permissionDecision !== 'deny', this.cwd);
    send({ type: 'user', session_id: this.sessionId, message: { role: 'user', content: [{
      type: 'tool_result', tool_use_id: this.turn.pending, is_error: result.error, content: result.text,
    }] } });
    this.turn.index++;
    this.advance();
  }
  async receive(frame: Frame): Promise<void> {
    if (frame.type === 'control_request') { this.control(frame); return; }
    if (frame.type === 'control_response') {
      await this.completeTool(frame);
      return;
    }
    if (frame.type !== 'user' || this.turn) return;
    send({ ...frame, session_id: this.sessionId, isReplay: true });
    this.turn = { reply: this.nextReply(), index: 0 };
    this.advance();
  }
}

export async function runClaudeFixture(args: readonly string[], script: string | undefined) {
  if (cliProbe('claude', args)) return;
  const resumed = args.indexOf('--resume');
  const sessionId = resumed >= 0 ? args[resumed + 1] ?? randomUUID() : randomUUID();
  const fixture = new ClaudeFixture(sessionId, script);
  await readStdio(frame => fixture.receive(frame));
}
