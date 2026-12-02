import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { readJsonFile, removePointerIfCurrent, resolveDaemonRegistryPath, writeJsonFile } from '../index.js';
import { writeJsonFileAtomicAsync } from '@jini-ai/platform/fs';
/** The real atomic writer (platform is a test dependency); hosts pass node-adapters' `createAtomicWriterPort` over platform's functions. */
const testWriter = { writeJson: writeJsonFileAtomicAsync };

test('object inputs preserve atomic state and guarded pointer removal', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'args-convention-'));
  try {
    const filePath = resolveDaemonRegistryPath({ dataDir: dir }, {});
    await writeJsonFile({ writer: testWriter, filePath, payload: { runId: 'new' } });
    await removePointerIfCurrent({ pointerPath: filePath, runId: 'old' });
    expect(await readJsonFile({ filePath })).toEqual({ runId: 'new' });
    await removePointerIfCurrent({ pointerPath: filePath, runId: 'new' });
    expect(await readJsonFile({ filePath })).toBeNull();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
