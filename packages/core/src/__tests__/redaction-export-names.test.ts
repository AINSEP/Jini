import { expect, it } from 'vitest';
import { exportSafeHost, exportSafeName, exportSafeRequestName, exportSafeRoute } from '../redaction.js';

it('lets names, routes and hosts from code leave, and drops paths, numbers and typed text whole', () => {
  for (const name of ['runs.start', 'TypeError', 'db:posts', 'known-host']) expect(exportSafeName(name)).toBe(name);
  for (const name of ['/Users/someone/file.txt', '555-123-4567', 'write a letter', 'GET /runs/:id', 'planted-secret'])
    expect(exportSafeName(name, { exactSecrets: ['planted-secret'] })).toBeUndefined();

  for (const route of ['/', '/api/admin/posts/:id', '/files/*splat']) expect(exportSafeRoute(route)).toBe(route);
  for (const route of ['/Users/someone/file.txt', '/search?q=words', '/call/555-123-4567'])
    expect(exportSafeRoute(route)).toBeUndefined();

  for (const request of ['GET /runs/:id', 'GET api.example.com', 'GET 127.0.0.1']) expect(exportSafeRequestName(request)).toBe(request);
  for (const request of ['CALL 555-123-4567', 'GET /Users/someone/file.txt', 'DELETE all of it'])
    expect(exportSafeRequestName(request)).toBeUndefined();
  expect(exportSafeHost('[::1]')).toBe('[::1]');
  expect(exportSafeHost('555-123-4567')).toBeUndefined();
});
