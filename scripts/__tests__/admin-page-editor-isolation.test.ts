import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { auditSubpathIsolation } from '../check-subpath-isolation.js';
import { REPO_ROOT } from '../lib/walk-imports.js';

// Runs the whole-repository isolation audit, with the same cost as fetch-query-isolation.
it('keeps browser-runtime page editor presets isolated to pages', async () => {
  const entries = ['./pages/page-editor-host', './pages/hooks/page-editor-host.hooks'];
  const manifest = JSON.parse(readFileSync(join(REPO_ROOT, 'packages/admin/package.json'), 'utf8'));
  // Run the graph scan outside the test worker so it can acknowledge runner progress.
  const { stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    import { auditSubpathIsolation } from './scripts/check-subpath-isolation.ts';
    const { closures, findings } = auditSubpathIsolation({ repoRoot: process.cwd() });
    const forAdmin = entry => entry.package === '@jini-ai/admin';
    process.stdout.write(JSON.stringify({ closures: closures.filter(forAdmin), findings: findings.filter(forAdmin) }));
  `], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 115_000, maxBuffer: 16 * 1024 * 1024 });
  const audit: ReturnType<typeof auditSubpathIsolation> = JSON.parse(stdout);
  for (const subpath of entries) {
    // Runtime and isolation domain are different axes: these execute in the browser but own pages.
    expect(manifest.jini.entries[subpath]).toBe('browser');
    expect(manifest.jini.isolation.entries[subpath]).toBe('pages');
    const closure = audit.closures.find(entry => entry.package === '@jini-ai/admin' && entry.subpath === subpath);
    expect(closure?.domain).toBe('pages');
    expect(closure?.files).toContain(`packages/admin/src/${subpath.slice(2)}.ts`);
    expect(audit.findings.filter(finding => finding.package === '@jini-ai/admin'
      && finding.subpath === subpath)).toEqual([]);
  }
}, 120_000);
