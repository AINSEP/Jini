import { expect, it, vi } from 'vitest';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { createRunAudit } from '../tool-gaps.js';
import { fixture } from './fixture.js';

it('refuses an audit subscription for an unknown run with a host-safe error', async () => {
  const f = fixture();
  const onEnd = vi.fn();
  const audit = createRunAudit({
    location: { runId: 'missing-run', site: 'site', chatId: 'chat', provider: 'provider' },
    identity: f.required.identity, lifecycle: createRunLifecycle({ eventLog: f.eventLog }),
    conversations: f.conversations, reporter: f.diagnostics.reporter,
    redact: f.required.diagnostics.redact, onEnd,
  });
  await expect(audit.subscribe({})).rejects.toMatchObject({
    name: 'AssistantHostError', message: 'Tool-gap subscription refused (unknown-run).',
  });
  await audit.flush({});
  expect(f.appendToolGap).not.toHaveBeenCalled();
  expect(onEnd).not.toHaveBeenCalled();
  expect(f.diagnostics.entries).toEqual([]);
  audit.stop({});
});
