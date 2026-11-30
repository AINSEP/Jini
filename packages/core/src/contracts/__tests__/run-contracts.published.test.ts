/** Build core first. A physical install proves these subpaths need no protocol, schema or host runtime. */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('loads the published run contracts with only core installed', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'jini-run-contracts-'));
  const coreRoot = fileURLToPath(new URL('../../../', import.meta.url));
  try {
    const installed = join(fixture, 'node_modules/@jini-ai/core');
    mkdirSync(installed, { recursive: true });
    // A symlink could hide an accidental protocol or vendor dependency through the workspace.
    cpSync(join(coreRoot, 'dist'), join(installed, 'dist'), { recursive: true });
    cpSync(join(coreRoot, 'package.json'), join(installed, 'package.json'));
    const output = execFileSync(process.execPath, ['--input-type=module', '-e', `
      const run = await import('@jini-ai/core/contracts/run');
      const events = await import('@jini-ai/core/contracts/run-events');
      const errors = await import('@jini-ai/core/contracts/api-errors');
      const error = errors.createApiError({ code: 'LEASE_EXPIRED', message: 'Retry the request.' }, { retryable: true });
      process.stdout.write(JSON.stringify({ version: events.RUN_PROTOCOL_VERSION,
        terminal: run.RUN_STATES.filter(state => run.isTerminalRunState({ state })),
        error: errors.decodeApiError({ body: errors.createApiErrorResponse({ error }) }) }));
    `], { cwd: fixture, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    expect(JSON.parse(output)).toEqual({ version: 1, terminal: ['succeeded', 'failed', 'cancelled'],
      error: { code: 'LEASE_EXPIRED', message: 'Retry the request.', retryable: true } });
  } finally { rmSync(fixture, { recursive: true, force: true }); }
});

it('loads the published storage and registry contracts with only core installed', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'jini-storage-contracts-'));
  const coreRoot = fileURLToPath(new URL('../../../', import.meta.url));
  try {
    const installed = join(fixture, 'node_modules/@jini-ai/core');
    mkdirSync(installed, { recursive: true });
    // Copy rather than link so the workspace cannot supply an undeclared schema dependency.
    cpSync(join(coreRoot, 'dist'), join(installed, 'dist'), { recursive: true });
    cpSync(join(coreRoot, 'package.json'), join(installed, 'package.json'));
    const output = execFileSync(process.execPath, ['--input-type=module', '-e', `
      const entries = ['event-log', 'journal', 'registry'];
      const exports = await Promise.all(entries.map(async entry =>
        Object.keys(await import('@jini-ai/core/contracts/' + entry))));
      process.stdout.write(JSON.stringify(exports));
    `], { cwd: fixture, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    expect(JSON.parse(output)).toEqual([[], [], []]);
  } finally { rmSync(fixture, { recursive: true, force: true }); }
});
