import { describe, expect, it, vi } from 'vitest';
import { ToolInputError, type CommandInputRecovery, type Principal, type RunRef } from '@jini-ai/core';
import type { LineStream } from '../line-stream.js';
import { writeToolExecution } from '../tool-execution-stream.js';
import { ToolRpcError, type ToolExecutionWireRequest } from '../../remote-tool-executor.js';
import type { ToolExecutionResult, ToolExecutor } from '../../tool-executor-types.js';

class FakeLineStream implements LineStream {
  private readonly controller = new AbortController();
  readonly response: Response = new Response(null, { status: 200 });
  readonly signal: AbortSignal = this.controller.signal;
  readonly lines: unknown[] = [];
  endCount = 0;

  write({ line }: { readonly line: unknown }): void {
    this.lines.push(line);
  }

  end(): void {
    this.endCount += 1;
  }
}

const principal: Principal = { id: 'user-1', roles: ['admin'] };
const run: RunRef = { id: 'run-1' };
const call: Omit<ToolExecutionWireRequest, 'executionId'> = {
  principal,
  run,
  toolId: 'demo-tool',
  input: { count: 'many' },
};

const SENTINEL = 'PRIVATE_SENTINEL_7f3a';
const NOT_DISPATCHED_MESSAGE = 'The remote tool call did not start.';
const OUTCOME_UNKNOWN_MESSAGE = 'The remote tool call outcome is unknown. Check what happened before repeating the call.';

function executorThatResolves(result: ToolExecutionResult): Pick<ToolExecutor, 'execute'> {
  return { execute: async () => result };
}

function executorThatRejects(error: unknown): Pick<ToolExecutor, 'execute'> {
  return {
    execute: async () => {
      throw error;
    },
  };
}

function privateRpcError(code: 'TOOL_NOT_DISPATCHED' | 'TOOL_OUTCOME_UNKNOWN'): ToolRpcError {
  return new ToolRpcError(
    { code, message: `transport failed: ${SENTINEL}` },
    { cause: new Error(`cause: ${SENTINEL}`) },
  );
}

function failureSpy() {
  return vi.fn((_required: { error: unknown; step: string }) => ({ errorId: 'unexpected-error-id' }));
}

describe('writeToolExecution terminal line', () => {
  it('writes one ToolRpcError line when the remote call never dispatched', async () => {
    const stream = new FakeLineStream();
    const reportFailure = failureSpy();

    await expect(writeToolExecution(
      { stream, call, executor: executorThatRejects(privateRpcError('TOOL_NOT_DISPATCHED')) },
      { reportFailure },
    )).resolves.toBeUndefined();

    expect(stream.lines).toStrictEqual([
      { type: 'throw', error: { name: 'ToolRpcError', code: 'TOOL_NOT_DISPATCHED', message: NOT_DISPATCHED_MESSAGE } },
    ]);
    expect(stream.endCount).toBe(1);
    expect(reportFailure).not.toHaveBeenCalled();
  });

  it('writes one ToolRpcError line when the remote call outcome is unknown', async () => {
    const stream = new FakeLineStream();
    const reportFailure = failureSpy();

    await expect(writeToolExecution(
      { stream, call, executor: executorThatRejects(privateRpcError('TOOL_OUTCOME_UNKNOWN')) },
      { reportFailure },
    )).resolves.toBeUndefined();

    expect(stream.lines).toStrictEqual([
      { type: 'throw', error: { name: 'ToolRpcError', code: 'TOOL_OUTCOME_UNKNOWN', message: OUTCOME_UNKNOWN_MESSAGE } },
    ]);
    expect(stream.endCount).toBe(1);
    expect(reportFailure).not.toHaveBeenCalled();
  });

  it('sends vetted record identifiers beside masked throw text and drops unsafe values', async () => {
    const stream = new FakeLineStream();
    const id = 'record-6ccb17ba-0690-44f6-8308-0b46a9a0c2f7';
    const secret = 'ghp_' + 'x'.repeat(36);
    const error = new ToolInputError({ message: `Check the record after using ${secret}.`, recordIds: [id, secret, 'bad id'] });
    await writeToolExecution({ stream, call, executor: executorThatRejects(error) });
    expect(stream.lines).toEqual([{ type: 'throw', error: {
      name: 'ToolInputError', message: expect.stringContaining('[REDACTED:'), recordIds: [id],
    } }]);
    expect(JSON.stringify(stream.lines)).not.toContain(secret);
  });

  it('keeps validation details, scrubs bearer tokens, and omits unrelated result fields', async () => {
    const stream = new FakeLineStream();
    const reportFailure = failureSpy();
    const bearerValue = 'SYNTHETICbearerVALUE123';
    const inputRecovery: CommandInputRecovery = {
      stage: 'invalid_command_arguments',
      command: { id: 'demo-tool', description: 'Demo tool', inputSchema: { type: 'object' } },
      issues: [{ path: '/count', kind: 'wrong_type', schema: { type: 'number' } }],
      guidance: ['Pass a number for count.'],
    };
    const richResult: ToolExecutionResult = {
      executionId: 'exec-rich',
      status: 'failed',
      errorKind: 'validation',
      error: `Invalid arguments: Authorization: Bearer ${bearerValue}`,
      normalizationNotes: ['trimmed surrounding whitespace'],
      failureStage: 'invalid_command_arguments',
      inputRecovery,
      output: { partial: 'not-for-the-wire' },
      errorId: 'err-rich-1',
      truncated: true,
    };

    await expect(writeToolExecution(
      { stream, call, executor: executorThatResolves(richResult) },
      { reportFailure },
    )).resolves.toBeUndefined();

    expect(stream.lines).toStrictEqual([{
      type: 'result',
      result: {
        executionId: 'exec-rich',
        status: 'failed',
        errorKind: 'validation',
        error: 'Invalid arguments: Authorization: Bearer [REDACTED:bearer_token]',
        normalizationNotes: ['trimmed surrounding whitespace'],
        failureStage: 'invalid_command_arguments',
        inputRecovery,
      },
    }]);
    expect(stream.endCount).toBe(1);
    expect(reportFailure).not.toHaveBeenCalled();
  });

  it('supplies a stable validation code when the executor supplies no details', async () => {
    const stream = new FakeLineStream();
    const reportFailure = failureSpy();
    const bareResult: ToolExecutionResult = { executionId: 'exec-bare', status: 'failed', errorKind: 'validation' };

    await expect(writeToolExecution(
      { stream, call, executor: executorThatResolves(bareResult) },
      { reportFailure },
    )).resolves.toBeUndefined();

    expect(stream.lines).toStrictEqual([{
      type: 'result',
      result: { executionId: 'exec-bare', status: 'failed', errorKind: 'validation', error: '[jini:invalid_command_arguments] The tool rejected its input without supplying field details.' },
    }]);
    expect(stream.endCount).toBe(1);
    expect(reportFailure).not.toHaveBeenCalled();
  });
});

it('streams a permission refusal without creating an incident or exposing unrelated fields', async () => {
  const stream = new FakeLineStream();
  const reportFailure = failureSpy();
  const error = 'You are not allowed to do this. Required permission: settings.write.';
  const result: ToolExecutionResult = { executionId: 'denial', status: 'failed', errorKind: 'forbidden', error, output: 'private' };

  await writeToolExecution({ stream, call, executor: executorThatResolves(result) }, { reportFailure });

  expect(stream.lines).toStrictEqual([{ type: 'result', result: { executionId: 'denial', status: 'failed', errorKind: 'forbidden', error } }]);
  expect(reportFailure).not.toHaveBeenCalled();
});
