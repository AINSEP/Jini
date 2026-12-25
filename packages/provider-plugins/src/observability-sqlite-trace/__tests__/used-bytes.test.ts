import { describe, expect, it } from 'vitest';
import { createSqliteStorageProbe } from '../load.js';

describe('createSqliteStorageProbe', () => {
  it('reads the bytes in use of each database under its label', async () => {
    const database = (bytes: number) => ({ query: () => [{ bytes }] });
    const probe = createSqliteStorageProbe({ databases: [{ name: 'app', db: database(4096) }, { name: 'trace', db: database(8192) }] });
    expect(await probe.read()).toEqual([{ name: 'app', bytes: 4096 }, { name: 'trace', bytes: 8192 }]);
  });
});
