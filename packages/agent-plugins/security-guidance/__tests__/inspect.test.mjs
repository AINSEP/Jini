import assert from 'node:assert/strict';
import { test } from 'node:test';
import inspect from '../inspect.mjs';

const scan = input => inspect.invoke({ input });
const config = data => ['```json', JSON.stringify(data), '```'].join('\n');

test('reports each built-in rule without reproducing the supplied text', () => {
  const sample = [
    'const password = "sample-credential";', 'eval(input);',
    '"SELECT name FROM accounts WHERE id = " + id', 'rejectUnauthorized: false',
    'child_process.exec(command)', 'chmod 777 folder', 'pickle.loads(payload)',
    'element.innerHTML = untrusted',
  ].join('\n');
  const result = scan({ content: sample });
  assert.equal(result.configurationIssue, false);
  assert.deepEqual(result.findings.map(finding => finding.id), [
    'hardcoded-secret', 'dynamic-eval', 'sql-concatenation', 'tls-verification',
    'shell-injection', 'world-writable', 'unsafe-deserialization', 'html-injection',
  ]);
  assert.doesNotMatch(JSON.stringify(result), /sample-credential/);
});

test('accepts disabled rules and case-sensitive literal matches', () => {
  const result = scan({
    content: 'chmod 777 folder; INTERNAL ONLY',
    configuration: config({ disabledRules: ['world-writable'], literalRules: [
      { id: 'custom-label', text: 'INTERNAL ONLY' }, { id: 'custom-other', text: 'internal only' },
    ] }),
  });
  assert.deepEqual(result, {
    findings: [{ id: 'custom-label', description: 'Review this match against your configured rule.' }],
    configurationIssue: false,
  });
});

test('invalid settings and duplicate literal IDs keep built-ins active and surface the settings error', () => {
  for (const configuration of ['not a JSON block', config({ literalRules: [
    { id: 'custom-same', text: 'first' }, { id: 'custom-same', text: 'second' },
  ] })]) {
    assert.deepEqual(scan({ content: 'chmod 777 folder', configuration }), {
      findings: [{ id: 'world-writable', description: 'Grant only the file permissions the process requires.' }],
      configurationIssue: true,
    });
  }
});

test('unrelated text produces no findings', () => {
  assert.deepEqual(scan({ content: 'Render using textContent.' }), { findings: [], configurationIssue: false });
});
