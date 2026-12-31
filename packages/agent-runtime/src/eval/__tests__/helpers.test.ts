import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { withEvalBrowser, EVAL_CHROMIUM_VERSION, createEvalAttemptReader, matchEvalCardEvidence, summarizeEvalReport } from '../index.js';

it('cleans up Chromium, a child and its profile on failure', async () => {
  let profile = '';
  const close = vi.fn(async () => {});
  const chromium = { async launchPersistentContext(path: string) {
    profile = path;
    return { browser: () => ({ version: () => EVAL_CHROMIUM_VERSION }), close };
  } };
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
  try {
    await expect(withEvalBrowser({ chromium, async run(_, track) {
      track(child);
      expect(existsSync(profile)).toBe(true);
      throw new Error('case failed');
    } })).rejects.toThrow('case failed');
    expect(close).toHaveBeenCalledOnce();
    expect(existsSync(profile)).toBe(false);
    expect(child.signalCode).toBeTruthy();
  } finally { child.kill(); }
});

it('refuses a different Chromium build and closes the context', async () => {
  const close = vi.fn(async () => {});
  const chromium = { async launchPersistentContext() {
    return { browser: () => ({ version: () => 'other' }), close };
  } };
  await expect(withEvalBrowser({ chromium, run: async () => {} })).rejects.toThrow(EVAL_CHROMIUM_VERSION);
  expect(close).toHaveBeenCalledOnce();
});

it('joins calls by run and phase, then matches approval evidence by id', async () => {
  const event = { runId: 'r', toolCallId: 't', toolId: 'write', phase: 'requested' };
  const read = createEvalAttemptReader({
    traces: async () => [event],
    metrics: async () => [{ ...event, cardId: 'a' }, { ...event, runId: 'other' }, { ...event, phase: 'done' }],
  });
  const evidence = await read(new Set(['r']));
  expect(evidence).toHaveLength(2);
  expect(matchEvalCardEvidence({ id: 'a', evidence })).toEqual([{ ...event, cardId: 'a' }]);
});

it('redacts both the returned rows and Markdown', () => {
  const title = 'Authorization: Bearer private-token-123456789';
  const result = summarizeEvalReport({ title, report: { suites: [{ specs: [{ title, tests: [{ status: 'unexpected' }] }] }] } });
  expect(JSON.stringify(result)).not.toContain('private-token');
});
