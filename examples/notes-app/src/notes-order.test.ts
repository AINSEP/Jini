import assert from 'node:assert/strict';
import { it } from 'node:test';
import { createInMemoryServer } from '@jini-ai/core/contracts/server/testing';
import { registerNotesApp } from './app.ts';
import { createSqlEntryRepo } from './notes-repo.ts';
import { databaseFixture, sampleEntry } from './test-support/database.ts';

it('keeps the most recently edited note first on the HTML and JSON lists', async (t) => {
  const f = databaseFixture({ t });
  const database = await f.open();
  const repo = createSqlEntryRepo({ kernel: database.kernel });
  await repo.save(sampleEntry({ id: 'a-older' }, { updatedAt: '2026-11-01T10:00:00.000Z' }));
  await repo.save(sampleEntry({ id: 'b-newer' }, { updatedAt: '2026-11-02T10:00:00.000Z' }));
  const memory = createInMemoryServer();
  await registerNotesApp({ app: memory.server, kernel: database.kernel, port: () => 3000 });
  const send = ({ path }: { path: string }) => memory.fetch(new Request(`http://127.0.0.1:3000${path}`, {
    headers: { host: '127.0.0.1:3000' },
  }));
  const json = await send({ path: '/api/notes' });
  assert.equal(json.status, 200);
  const result = await json.json() as { notes: { slug: string }[] };
  assert.deepEqual(result.notes.map((note) => note.slug), ['b-newer', 'a-older']);
  const html = await send({ path: '/' });
  assert.equal(html.status, 200);
  const links = [...(await html.text()).matchAll(/href="\/notes\/([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(links, ['b-newer', 'a-older']);
});
