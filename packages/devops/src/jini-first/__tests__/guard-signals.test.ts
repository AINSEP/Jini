import { expect, it } from 'vitest';
import { signalFindings, sourceFinding } from '../findings.js';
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

it.each([
  'const message = `Hello ${name}`;',
  'const message = `Hello ${{ name: `nested ${name} setInterval()` }.name}`;',
  'const message = `Hello ${/}/.test(name) ? name : ""}`;',
])('finds a guarded call on either side of %s', template => {
  const guarded = 'setInterval(() => {}, 1);';
  expect(sourceFinding('worker.ts', template, matcher)).toEqual([]);
  for (const content of [template + '\n' + guarded, guarded + '\n' + template]) {
    expect(sourceFinding('worker.ts', content, matcher).map(item => item.entryPoint))
      .toEqual(['@jini-ai/daemon']);
  }
});

it('counts calls inside substitutions and in code after the template', () => {
  const before = 'const message = `Hello ${setInterval(() => {}, 1)}`;';
  expect(signalFindings('worker.ts', before, matcher)).toHaveLength(1);
  expect(signalFindings('worker.ts', before + '\nsetInterval(() => {}, 1);', matcher, before))
    .toHaveLength(1);
});

it('checks reviewed exports and filenames without matching partial names', () => {
  expect(sourceFinding('worker.ts', 'export function parseCron() {}', matcher).map(item => item.importLine))
    .toEqual(["import { parseCron } from '@jini-ai/core/routine-schedule';"]);
  expect(sourceFinding('merge-pdfs.ts', 'export function mergePdfs() {}', matcher).map(item => item.importLine))
    .toEqual(["import { mergePdfs } from '@jini-ai/file-processor/write/pdf';"]);
  expect(sourceFinding('parse-cron.ts', "export { parseCron } from '@jini-ai/core/routine-schedule';", matcher)).toEqual([]);
  expect(sourceFinding('parse-cron/format.ts', 'export function format() {}', matcher)).toEqual([]);
  expect(sourceFinding('merge-pdfs-dialog.ts', 'export function mergePdfsDialog() {}', matcher)).toEqual([]);
  expect(sourceFinding('parse-cron.ts', "import { parseCron } from '@jini-ai/core/routine-schedule';\nexport const next = parseCron('* * * * *');", matcher))
    .toEqual([]);
});
