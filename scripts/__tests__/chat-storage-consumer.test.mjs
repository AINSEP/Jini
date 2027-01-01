import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'vitest';
import { fileURLToPath } from 'node:url';

test('chat runtime uses a borrowed kernel without installing the SQLite wrapper peer', () => {
  const chat = fileURLToPath(new URL('../../packages/chat/', import.meta.url));
  const root = mkdtempSync(join(tmpdir(), 'chat-consumer-'));
  const modules = join(root, 'node_modules');
  const target = join(modules, '@jini-ai/chat');
  try {
    mkdirSync(target, { recursive: true });
    cpSync(join(chat, 'dist'), join(target, 'dist'), { recursive: true });
    cpSync(join(chat, 'package.json'), join(target, 'package.json'));
    const { dependencies } = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8'));
    for (const name of [...Object.keys(dependencies), 'kysely']) {
      // Simulate a host that supplies a kernel and omits the packaged database adapter.
      if (name === '@jini-ai/db') continue;
      mkdirSync(dirname(join(modules, name)), { recursive: true });
      symlinkSync(join(chat, 'node_modules', name), join(modules, name), 'junction');
    }
    execFileSync(process.execPath, ['--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      await assert.rejects(import('@jini-ai/db/kernel/sqlite'), { code: 'ERR_MODULE_NOT_FOUND' });
      const runtime = await import('@jini-ai/chat/store/runtime');
      assert.equal(typeof runtime.createChatHistoryStore, 'function');
      assert.equal(typeof runtime.createChatMaintenanceForKernel, 'function');
      const sqlite = await import('@jini-ai/chat/store/sqlite');
      const scope = { scopeId: 's', ownerKind: 'user', ownerId: 'u' };
      const clock = { nowMs: () => 0 };
      const borrowed = sqlite.createSqliteChatStore({
        scope, clock, kernel: { dialect: 'sqlite', transport: 'better-sqlite3' },
      });
      assert.equal(typeof borrowed.pageMessages, 'function');
      const store = sqlite.createChatHistoryStore({ db: {}, scope, clock });
      const maintenance = sqlite.createChatHistoryMaintenance({ db: {} });
      await assert.rejects(maintenance.sweepExpired({}), /Install @jini-ai\\/db/);
      await assert.rejects(store.list(), /Install @jini-ai\\/db/);
    `], { cwd: root, stdio: 'pipe' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
