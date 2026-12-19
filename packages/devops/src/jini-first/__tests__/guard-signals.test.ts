import { expect, it } from 'vitest';
import { sourceFinding } from '../findings.js';
import { createCapabilityMatcher, loadCapabilities } from '../index.js';

const matcher = createCapabilityMatcher(loadCapabilities());

it('routes documented libraries and flags direct timer and webhook implementations', () => {
  expect(['papaparse', 'node-cron', 'croner', '@slack/webhook'].map(name => matcher.dependency(name)?.entryPoint))
    .toEqual(['@jini-ai/file-processor', '@jini-ai/daemon', '@jini-ai/daemon', '@jini-ai/integrations/webhooks']);
  expect(sourceFinding('worker.ts', 'setInterval(() => sweep(), 5000)', matcher).map(item => item.entryPoint))
    .toEqual(['@jini-ai/daemon']);
  expect(sourceFinding('notify.ts', "fetch('https://hooks.slack.com/services/example')", matcher).map(item => item.entryPoint))
    .toEqual(['@jini-ai/integrations/webhooks']);
  expect(sourceFinding('notify.ts', "fetch('https://discord.com/api/webhooks/example')", matcher).map(item => item.entryPoint))
    .toEqual(['@jini-ai/integrations/webhooks']);
  expect(sourceFinding('notes.ts', "// setInterval() or 'https://hooks.slack.com/services/example'", matcher)).toEqual([]);
});
