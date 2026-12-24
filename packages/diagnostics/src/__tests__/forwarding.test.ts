import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** Every subpath npm has for this package. Removing one breaks an installed host. */
const released = [
  './web-evidence/testing',
  './redaction/repo-secret-scan',
  '.',
  './redaction/secrets-only',
  './observability',
  './observability/node',
  './web-evidence',
  './web-evidence/playwright',
  './web-evidence/page-body',
  './web-evidence/site-path-policy',
  './web-evidence/published-page',
  './web-evidence/live-url',
  './web-evidence/capture-budget',
  './web-evidence/capture-clock',
  './web-evidence/playwright-page-capture',
  './domain-dns',
  './local-text',
  './console-tee',
  './log-file',
  './browser-diagnostics',
  './server-logs/read-server-logs',
  './server-logs/agent-tools',
  './server-logs/tool-registrations',
  './observability/tool-registrations',
  './tool-audit/repo.memory',
  './tool-audit/repo',
  './tool-audit/tool-gaps.repo',
  './tool-audit/tool-registrations',
  './web-evidence/agent-tools',
  './web-evidence/web-screenshot/agent-tools',
  './web-evidence/web-screenshot/tool-registrations',
  './redaction/repo-secret-scan.node',
];

const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

function newPath(subpath: string): string {
  if (subpath === '.') return './support-bundle';
  if (subpath === './observability') return '.';
  return subpath.replace(/^\.\/observability\//, './');
}

describe('deprecated diagnostics forwarder', () => {
  it('still exports every released subpath', () => {
    expect(Object.keys(manifest.exports)).toEqual(released);
  });

  it.each(released)('%s exposes the same names as its new path', async (subpath) => {
    const built: string = manifest.exports[subpath].default;
    expect(manifest.exports[subpath]).toEqual({ types: built.replace(/js$/, 'd.ts'), import: built, default: built });
    const forwarded = await import(/* @vite-ignore */ built.replace('./dist/', '../').replace(/js$/, 'ts'));
    const current = await import(/* @vite-ignore */ `@jini-ai/observability${newPath(subpath).slice(1)}`);
    expect(Object.keys(forwarded).sort()).toEqual(Object.keys(current).sort());
    for (const name of Object.keys(current)) expect(forwarded[name]).toBe(current[name]);
  });
});
