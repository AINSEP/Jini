import { describe, expect, it } from 'vitest';
import { describeChildExit, fromChildExit, fromHttpResponse, fromThrown, failureReason } from '../index.js';

describe('failure evidence', () => {
  it('retains nested vendor codes and HTTP status without copying request data', async () => {
    const response = Response.json({ error: { code: 'quota', message: 'Balance exhausted for Bearer short' },
      request: { prompt: 'private text' } }, { status: 429 });
    const failure = await fromHttpResponse({ response }, { runId: 'r1' });
    expect(failure).toMatchObject({ code: 'quota', status: 429, runId: 'r1', vendorMessage: expect.stringContaining('Balance exhausted') });
    expect(JSON.stringify(failure)).not.toMatch(/short|private text/);
    expect(failureReason({ failure })).toContain('HTTP 429');
  });

  it("leads with the server's sentence, and with the code when there is none", () => {
    expect(failureReason({ failure: { code: 'VALIDATION_ERROR', status: 400, vendorMessage: 'Pick another model.' } }))
      .toBe('Pick another model.\nVALIDATION_ERROR · HTTP 400');
    expect(failureReason({ failure: { code: 'VALIDATION_ERROR', status: 400 } })).toBe('VALIDATION_ERROR · HTTP 400');
  });

  it('bounds plain text and cancels an oversized stream without waiting for EOF', async () => {
    let cancelled = false;
    const response = new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode('unavailable '.repeat(2000))); },
      cancel() { cancelled = true; },
    }), { status: 503 });
    const failure = await fromHttpResponse({ response });
    expect(failure.code).toBe('HTTP_503');
    // The 2048th character falls inside a word, which is left out whole.
    expect(failure.vendorMessage).toBe('unavailable '.repeat(170).trim());
    expect(cancelled).toBe(true);
  });

  it('keeps status when the response can no longer be read', async () => {
    const response = new Response('consumed', { status: 403 });
    await response.text();
    expect(await fromHttpResponse({ response })).toEqual({ code: 'HTTP_403', status: 403 });
  });

  it('keeps the end of stderr, zero exit codes, and a signal, redacting before slicing', () => {
    const failure = fromChildExit({ exitCode: 0, signal: 'SIGTERM', stderrTail: 'a'.repeat(3000) + ' Bearer fragile\nlast line' });
    expect(failure).toMatchObject({ exitCode: 0, signal: 'SIGTERM' });
    // The 3000-character word broken by the cut is left out whole.
    expect(failure.stderrTail).toMatch(/^Bearer \[REDACTED:[a-z_]+\]\nlast line$/);
    expect(failure.stderrTail).not.toContain('fragile');
  });

  it('preserves typed errors and masks exact secrets without serializing causes or stacks', () => {
    const error = Object.assign(new Error('No access for my-value', { cause: { private: true } }), { code: 'E_ACCESS', status: 403 });
    const failure = fromThrown({ error }, { code: 'OTHER', exactSecrets: ['my-value'] });
    expect(failure).toEqual({ code: 'E_ACCESS', status: 403, vendorMessage: 'No access for [REDACTED:exact_secret]' });
    expect(fromThrown({ error: { failure } }, { runId: 'r' })).toEqual({ ...failure, runId: 'r' });
  });

  it('fills missing evidence from a typed wrapper without replacing vendor text', () => {
    const error = Object.assign(new Error('Billing refused'), {
      code: 'ACCOUNT_LIMIT', failure: { code: 'HTTP_402', status: 402 },
    });
    expect(fromThrown({ error })).toEqual({ code: 'ACCOUNT_LIMIT', status: 402, vendorMessage: 'Billing refused' });
    expect(fromThrown({ error: { ...error, message: 'denied', failure: { ...error.failure, vendorMessage: 'Renew subscription' } } }))
      .toEqual({ code: 'ACCOUNT_LIMIT', status: 402, vendorMessage: 'Renew subscription' });
  });

  it('does not let a throwing getter replace the original failure', () => {
    expect(fromThrown({ error: { code: 'BROKEN', get message() { throw new Error('secret'); } } })).toEqual({ code: 'BROKEN' });
  });
});

describe('describeChildExit', () => {
  it.each([
    [{ signal: 'SIGKILL' }, 'was force-killed (SIGKILL)'],
    [{ exitCode: null, signal: 'SIGPIPE' }, 'was stopped by a signal (SIGPIPE)'],
    [{ signal: 'password=x' }, 'was stopped by an unrecognised signal'],
    [{ exitCode: 0, signal: null }, 'exited normally (exit code 0)'],
    [{ exitCode: 2 }, 'exited with an error (exit code 2)'],
    [{}, 'ended without reporting an exit code or signal'],
  ])('puts %o in plain words', (exit, words) => {
    expect(describeChildExit(exit)).toBe(words);
  });
});
