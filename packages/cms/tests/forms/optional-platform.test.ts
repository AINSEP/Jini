/** Packed public entry points run in plain Node outside the workspace's peer symlinks. */
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { copyRuntimeTree, fixture, pack, packages, run } from '../../../../scripts/testing/packed-fixture.js';

it('loads packed Forms and validates a submission without platform installed', () => {
  const dir = fixture('cms-forms-no-platform-');
  try {
    copyRuntimeTree(dir, '@jini-ai/cms', join(packages, 'cms'));
    pack(dir, 'cms');
    expect(existsSync(join(dir, 'node_modules/@jini-ai/platform'))).toBe(false);
    // REGRESSION: an eager sender re-export made this existing public entry require platform.
    const result = run(dir, `
      import assert from 'node:assert/strict';
      const forms = await import('@jini-ai/cms/forms');
      assert.equal('createFormsEmailSender' in forms, false);
      const result = forms.validateSubmissionPayload({
        definition: { fields: [{ id: 'email', name: 'email', label: 'Email', type: 'email', required: true }] },
        body: { email: 'reader@example.org' },
      });
      assert.deepEqual(result, { valid: true, data: { email: 'reader@example.org' } });
      await assert.rejects(import('@jini-ai/platform/mail/senders'), { code: 'ERR_MODULE_NOT_FOUND' });
      console.log('forms-without-platform');
    `);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe('forms-without-platform');
    expect(result.stderr).toBe('');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
