import assert from 'node:assert/strict';
import * as filesystem from 'node:fs/promises';
import { createServer, get, type IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { it } from 'vitest';
import { createStagedFileAdapter } from '../staged-file.js';

it('cancels and removes a partial upload while the source is waiting for its next chunk', async () => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Length': 8 });
    response.write('half');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const controller = new AbortController();
  const reason = new Error('Upload cancelled');
  const base = await filesystem.mkdtemp(join(tmpdir(), 'media-transfer-'));
  const adapter = createStagedFileAdapter({
    filesystem,
    sniffContentType: () => 'application/octet-stream',
    async withTempRoot({ work }) {
      const root = await filesystem.mkdtemp(join(base, 'upload-'));
      try { return await work({ root }); }
      finally { await filesystem.rm(root, { recursive: true }); }
    },
  });
  const chunks = await new Promise<IncomingMessage>((resolve, reject) => {
    get({ host: '127.0.0.1', port: address.port }, resolve).on('error', reject);
  });
  try {
    const pending = adapter.withStagedFile({
      chunks, byteLength: 8, contentType: 'application/octet-stream',
      onProgress({ bytes }) {
        assert.equal(bytes, 4);
        setImmediate(() => controller.abort(reason));
      },
      consume: async () => assert.fail('A partial upload cannot be published'),
    }, { signal: controller.signal });
    await assert.rejects(Promise.race([pending, delay(1500, 'still waiting', { ref: false })]), error => error === reason);
    assert.equal(chunks.destroyed, true);
    assert.deepEqual(await filesystem.readdir(base), []);
  } finally {
    chunks.destroy();
    server.closeAllConnections();
    server.close();
    await filesystem.rm(base, { recursive: true, force: true });
  }
});
