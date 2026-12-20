import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAgentRunHandler, createReminderHandler } from '../lib/handlers.mjs';
import create from '../tools/create.mjs';

test('a reminder produces ahead content and records its late delivery without approval', async () => {
  const reminder = createReminderHandler();
  assert.equal(reminder.creationApproval, 'none');
  const input = { text: 'Send content' };
  assert.deepEqual(reminder.aheadContent(input), { title: 'Reminder', body: input.text });
  const entries = [];
  const { completion } = reminder.start({
    routine: { schedule: { timezone: 'UTC' } },
    input, catchUp: true, slotAt: Date.UTC(2026, 11, 20, 9), entry: line => entries.push(line),
  });
  const outcome = await completion;
  assert.match(outcome.notify.text, /^Send content \(was due at Dec 20, 2026, 9:00 AM\)$/);
  assert.deepEqual(entries, [{ level: 'info', text: outcome.notify.text }]);
});

test('a judged job with no verdict fails without a notification', async () => {
  const handler = createAgentRunHandler({ startRun: () => ({ completion: Promise.resolve({ text: 'Done' }) }) });
  const outcome = await handler.start({ input: { notifyWhen: 'judged' } }).completion;
  assert.deepEqual(outcome, {
    status: 'failed', errorCode: 'ROUTINE_VERDICT_MISSING',
    error: 'ROUTINE_VERDICT_MISSING: expected a final JSON object with boolean notify and string text',
  });
});

test('the reminder shortcut preserves the requested instant in the workspace zone', async () => {
  const tool = create.withWorkspace({ scheduler: { create: draft => draft }, timeZone: 'America/Los_Angeles' });
  const result = await tool.invoke({ input: { remind: { text: 'Send content', at: '2026-12-20T09:00:00-08:00' } } });
  assert.deepEqual(result, {
    name: 'Send content', job: { kind: 'reminder', input: { text: 'Send content' } },
    schedule: { kind: 'once', at: Date.UTC(2026, 11, 20, 17), timezone: 'America/Los_Angeles' },
    missedRun: 'catch-up-one', delivery: { channels: ['desktop'], severity: 'normal' },
  });
});
