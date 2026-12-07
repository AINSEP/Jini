import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { findMenu, relayFindResults } from '../electron/usability/index.js';

it('publishes desktop-host subpaths with explicit runtime metadata', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const entries: Record<string, [string, string]> = {
    '.': ['index', 'desktop'],
    './bridge-testing': ['bridge-testing', 'universal'],
    './electron': ['electron/index', 'desktop'],
    './electron/preload': ['electron/preload/ipc-subscribe', 'desktop'],
    './electron/selftest': ['electron/selftest/selftest-tracker', 'desktop'],
    './shutdown': ['shutdown/index', 'node'],
    './electron/navigation-policy': ['electron/navigation-policy/index', 'desktop'],
    './electron/updates': ['electron/updates/index', 'desktop'],
    './node-toolchain': ['node-toolchain/index', 'node'],
    './electron/usability': ['electron/usability/index', 'desktop'],
  };
  for (const [subpath, [entry, runtime]] of Object.entries(entries)) {
    expect(manifest.exports[subpath]).toEqual({ types: `./dist/${entry}.d.ts`, import: `./dist/${entry}.js`, default: `./dist/${entry}.js` });
    expect(manifest.jini.entries[subpath]).toBe(runtime);
  }
  expect(manifest.jini.isolation.entries['./bridge-testing']).toBe('bridge');
});

it('uses object arguments for menu commands and detaches the exact result listener', () => {
  const sent: unknown[] = [];
  const menu = findMenu({ channel: 'host:find', labels: { menu: 'Search', item: 'Find' } });
  menu.submenu[0].click({ window: { isDestroyed: () => false, webContents: { send: args => { sent.push(args); } } } });
  expect(sent).toEqual([{ channel: 'host:find' }]);
  let attached: unknown;
  let detached: unknown;
  const dispose = relayFindResults({ resultChannel: 'host:result', window: { isDestroyed: () => false, webContents: {
    on: ({ listener }) => { attached = listener; },
    removeListener: ({ listener }) => { detached = listener; },
    send: () => {},
  } } });
  dispose();
  expect(detached).toBe(attached);
});
