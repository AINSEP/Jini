import { expect, it, vi } from 'vitest';
import { createSeoEntryController } from '../controllers/seo-entry.controller.js';
import type { AdminSeoPort } from '../ports.js';

/** An SEO port whose writes wait until the test lets them settle. */
function heldPort() {
  const writes: { body: unknown; resolve: () => void; reject: (error: Error) => void }[] = [];
  const putSeoEntry = vi.fn((_target: unknown, body: unknown) => new Promise((resolve, reject) => {
    writes.push({ body, resolve: () => resolve({ title: 'stored' }), reject });
  }));
  const api = { putSeoEntry, getSeoEntry: async () => ({ title: 'loaded' }), analyzeSeoEntry: async () => ({ score: 1 }) } as unknown as AdminSeoPort;
  return { api, writes };
}

it('keeps overrides typed or cleared during the save, and sends only those next', async () => {
  const { api, writes } = heldPort();
  const c = createSeoEntryController({ api, entryId: 'e1' });
  c.setField({ key: 'title', value: 'First' });
  c.setField({ key: 'description', value: 'Same' });
  const run = c.save();
  c.setField({ key: 'title', value: 'First and more' });
  c.setField({ key: 'canonical', value: '' });
  writes[0]!.resolve();
  await run;
  expect(c.getSnapshot()).toMatchObject({ saving: false, notice: 'Saved.' });
  expect(c.getSnapshot().touched).toEqual({ title: 'First and more', canonical: null });
  void c.save();
  expect(writes[1]!.body).toEqual({ title: 'First and more', canonical: null });
});

it('ignores a second save while one is running and accepts one after a failure', async () => {
  const { api, writes } = heldPort();
  const c = createSeoEntryController({ api, entryId: 'e1' });
  c.setField({ key: 'title', value: 'First' });
  const run = c.save();
  await c.save();
  expect(writes).toHaveLength(1);
  writes[0]!.reject(new Error('offline'));
  await run;
  expect(c.getSnapshot()).toMatchObject({ saving: false, saveError: 'offline', touched: { title: 'First' } });
  void c.save();
  expect(writes).toHaveLength(2);
});
