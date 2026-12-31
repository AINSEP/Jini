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
      mkdirSync(dirname(join(modules, name)), { recursive: true });
      symlinkSync(join(chat, 'node_modules', name), join(modules, name), 'junction');
    }
    execFileSync(process.execPath, ['--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      const runtime = await import('@jini-ai/chat/store/runtime');
      assert.equal(typeof runtime.createChatHistoryStore, 'function');
      assert.equal(typeof runtime.createChatMaintenanceForKernel, 'function');
      await assert.rejects(import('@jini-ai/chat/store/sqlite'), /Install @jini-ai\\/db/);
    `], { cwd: root, stdio: 'pipe' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
