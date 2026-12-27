import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

// RT-2 (owner retire order, 2026-11-22) deleted the `db/core` and `db/sqlite` compatibility shims; their
// owner is `@jini-ai/db`. The outbox entry stays because a host composes it directly. Pin the manifest so a
// shim entry, or the database peer it needed, cannot come back without this test being changed on purpose.
// The domain-event in-memory adapters (`events/memory-bus`) and domain-port worker binding
// (`events/domain-outbox`) were added on purpose in the w4-runtime extraction; neither touches a database.
// `events/outbox-trace-parent` (the persisted W3C trace parent an outbox row carries to its worker) was
// added on purpose in the X4-03 extraction (2e5984c66, minor changeset); it touches no database either.
// The fenced SQL adapter is an explicit entry, not a reinstated database shim or driver peer.
test('the package pins its public event, notification, and erasure entries without a database peer', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  expect(Object.keys(manifest.exports)).toEqual([
    './events/outbox', './events/outbox/sql', './events/memory-bus', './events/domain-outbox',
    './events/outbox-trace-parent', './subject-erasure', './notifications', './notifications/types',
  ]);
  expect(manifest.exports['./events/outbox']).toEqual({
    types: './dist/events/outbox/index.d.ts', import: './dist/events/outbox/index.js', default: './dist/events/outbox/index.js',
  });
  expect(manifest.exports['./events/outbox/sql']).toEqual({
    types: './dist/events/outbox/sql/index.d.ts', import: './dist/events/outbox/sql/index.js', default: './dist/events/outbox/sql/index.js',
  });
  expect(manifest.exports['./events/memory-bus']).toEqual({
    types: './dist/events/memory-bus.d.ts', import: './dist/events/memory-bus.js', default: './dist/events/memory-bus.js',
  });
  expect(manifest.exports['./events/domain-outbox']).toEqual({
    types: './dist/events/domain-outbox.d.ts', import: './dist/events/domain-outbox.js', default: './dist/events/domain-outbox.js',
  });
  expect(manifest.exports['./events/outbox-trace-parent']).toEqual({
    types: './dist/events/outbox-trace-parent.d.ts', import: './dist/events/outbox-trace-parent.js', default: './dist/events/outbox-trace-parent.js',
  });
  expect(manifest.exports['./notifications']).toEqual({
    types: './dist/notifications/index.d.ts', import: './dist/notifications/index.js', default: './dist/notifications/index.js',
  });
  expect(manifest.exports['./notifications/types']).toEqual({
    types: './dist/notifications/types.d.ts', import: './dist/notifications/types.js', default: './dist/notifications/types.js',
  });
  expect(manifest.jini.entries['./notifications/types']).toBe('universal');
  expect(manifest.typesVersions).toEqual({ '*': {
    'events/outbox': ['./dist/events/outbox/index.d.ts'],
    'events/outbox/sql': ['./dist/events/outbox/sql/index.d.ts'],
    'events/memory-bus': ['./dist/events/memory-bus.d.ts'],
    'events/domain-outbox': ['./dist/events/domain-outbox.d.ts'],
    'events/outbox-trace-parent': ['./dist/events/outbox-trace-parent.d.ts'],
    'subject-erasure': ['./dist/subject-erasure/index.d.ts'],
    'notifications': ['./dist/notifications/index.d.ts'],
    'notifications/types': ['./dist/notifications/types.d.ts'],
  } });
  expect(manifest.private).not.toBe(true);
  expect(manifest.publishConfig.access).toBe('public');
  expect(manifest.peerDependencies?.['@jini-ai/db']).toBeUndefined();
  expect(manifest.jini.optionalPeers?.['@jini-ai/db']).toBeUndefined();
});
