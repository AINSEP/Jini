import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'vitest';
import { fileURLToPath } from 'node:url';

const pkg = fileURLToPath(new URL('../../packages/agent-plugins/', import.meta.url));
const tsrs = join(dirname(createRequire(import.meta.url).resolve('tsrs/package.json')), 'bin/tsrs');

test('office pages and notification channels expose typed factories to a strict host', () => {
  const dir = mkdtempSync(join(pkg, '.consumer-'));
  try {
    writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({
      compilerOptions: { strict: true, noEmit: true, target: 'es2023', module: 'nodenext', types: [] },
    }));
    writeFileSync(join(dir, 'host.mts'), `
      import docs, { createDocsPage } from '@jini-ai/agent-plugins/office/docs';
      import sheets, { createSpreadsheetPageAdapter } from '@jini-ai/agent-plugins/office/spreadsheets';
      import slides, { loadSlidesPage } from '@jini-ai/agent-plugins/office/slides';
      import exportsPage, { createExportPage } from '@jini-ai/agent-plugins/office/export';
      import notes, { createNotesPage } from '@jini-ai/agent-plugins/office/notes';
      import stickies, { createStickiesPage } from '@jini-ai/agent-plugins/office/stickies';
      import { createChatChannel } from '@jini-ai/agent-plugins/scheduler/notify/core';
      import { createMacOSChannel } from '@jini-ai/agent-plugins/scheduler/notify/macos';

      const pages = [docs, sheets, slides, exportsPage, notes, stickies];
      const titles: string[] = pages.map(page => page.title);
      const adapters = [createDocsPage(), createSpreadsheetPageAdapter(), await loadSlidesPage(),
        createExportPage(), createNotesPage(), createStickiesPage()];
      const mounts: Function[] = adapters.map(page => page.mount);
      const remote = createChatChannel({ id: 'inbox', send: async ({ idempotencyKey }) => ({ ref: idempotencyKey }) });
      const ids: string[] = [remote.id, createMacOSChannel().id];
    `);
    const result = spawnSync(process.execPath, [tsrs, '-p', dir], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stdout + result.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
