import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { expect, it } from 'vitest';

const options = {
  cwd: fileURLToPath(new URL('../../', import.meta.url)),
  overrideConfigFile: fileURLToPath(new URL('../../development/quality/eslint.sonar.config.mjs', import.meta.url)),
};

it('does not activate unavailable rules from copied directives in generated payloads', async () => {
  const eslint = new ESLint(options);
  const filePath = 'packages/provider-plugins/plugins/generated/server/index.mjs';
  expect(await eslint.isPathIgnored(filePath)).toBe(false);
  const [result] = await eslint.lintText([
    '/* eslint-disable @typescript-eslint/no-explicit-any */',
    '/* eslint-enable @typescript-eslint/unified-signatures */',
    'export const ready = true;',
  ].join('\n'), { filePath });

  expect(result).toBeDefined();
  expect(result!.errorCount).toBe(0);
  expect(result!.fatalErrorCount).toBe(0);
  expect(result!.messages.filter(message => /Definition for rule .* was not found/.test(message.message))).toEqual([]);
});

it('does not let authored source suppress a standalone Sonar finding', async () => {
  const [result] = await new ESLint(options).lintText([
    '// eslint-disable-next-line sonarjs/no-identical-expressions',
    'export const same = (value: boolean) => value && value;',
  ].join('\n'), { filePath: 'packages/core/src/inline-directive-probe.ts' });

  expect(result).toBeDefined();
  expect(result!.messages).toEqual(expect.arrayContaining([
    expect.objectContaining({ ruleId: 'sonarjs/no-identical-expressions', severity: 1 }),
  ]));
});

it('analyzes authored coverage tooling while ignoring generated coverage reports', async () => {
  const eslint = new ESLint(options);
  const filePath = 'packages/devops/src/checks/coverage/sonar-probe.ts';
  expect(await eslint.isPathIgnored(filePath)).toBe(false);
  expect(await eslint.isPathIgnored('packages/devops/coverage/report.ts')).toBe(true);
  const [result] = await eslint.lintText('export const same = (value: boolean) => value && value;', { filePath });
  expect(result!.messages).toEqual(expect.arrayContaining([
    expect.objectContaining({ ruleId: 'sonarjs/no-identical-expressions', severity: 1 }),
  ]));
  expect(result!.errorCount).toBe(0);
});

it('keeps standalone findings advisory and exposes fatal parser errors', async () => {
  const eslint = new ESLint(options);
  const config = await eslint.calculateConfigForFile('packages/core/src/sonar-probe.ts');
  const rules: Record<string, unknown> = config.rules;
  let activeRules = 0;
  for (const [name, value] of Object.entries(rules)) {
    const severity = Array.isArray(value) ? value[0] : value;
    if (severity === 0 || severity === 'off') continue;
    activeRules += 1;
    expect(name.startsWith('sonarjs/')).toBe(true);
    expect(severity).toBe(1);
  }
  expect(activeRules).toBeGreaterThan(0);
  const [result] = await eslint.lintText('export const broken = ;', {
    filePath: 'packages/core/src/sonar-probe.ts',
  });
  expect(result!.errorCount).toBe(1);
  expect(result!.fatalErrorCount).toBe(1);
  expect(result!.messages[0]).toMatchObject({ ruleId: null, severity: 2, fatal: true });
});
