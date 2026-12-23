import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync(new URL('../styles/stickies.css', import.meta.url), 'utf8');

it('drags a frameless pinned window by its title bar and leaves its buttons clickable', () => {
  expect(css).toContain('.jini-office-sticky-window-title { app-region: drag; -webkit-app-region: drag; }');
  expect(css).toContain('.jini-office-sticky-window-title button { app-region: no-drag; -webkit-app-region: no-drag; }');
});
