import { chmodSync, linkSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { registry } from './records.js';

it('retains a closed record, protects a newer instance and reports unsafe records', () => {
  const dir = mkdtempSync(join(tmpdir(), 'apps-'));
  const report = vi.fn();
  try {
    const records = registry(dir, { id: 'a', name: 'A', icon: '', open: 'a:' }, report);
    const instance = randomUUID();
    records.publish(9000, instance);
    records.close(instance);
    expect(records.get('a')?.port).toBeNull();
    records.publish(9001, randomUUID());
    records.close(instance);
    expect(records.get('a')?.port).toBe(9001);
    const damaged = join(dir, 'bad.json');
    writeFileSync(damaged, '{', { mode: 0o600 });
    symlinkSync(damaged, join(dir, 'link.json'));
    linkSync(join(dir, 'a.json'), join(dir, 'hard.json'));
    expect(records.list()).toEqual([]);
    expect(report).toHaveBeenCalledWith({ file: 'bad.json', reason: 'damaged' });
    expect(report).toHaveBeenCalledWith({ file: 'link.json', reason: 'linked' });
    expect(report).toHaveBeenCalledWith({ file: 'hard.json', reason: 'linked' });
    if (process.getuid) {
      chmodSync(damaged, 0o644);
      records.list();
      expect(report).toHaveBeenCalledWith({ file: 'bad.json', reason: 'permissions' });
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
