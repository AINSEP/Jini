import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';

// jsdom has no layout, so this pins the rules that keep a narrow dialog from scrolling sideways.
const css = readFileSync(resolve(__dirname, '../../styles/chat-settings.css'), 'utf8');

afterEach(() => { document.head.innerHTML = ''; document.body.innerHTML = ''; });

it('scrolls only the tab bar when the tabs are wider than the dialog', () => {
  document.head.innerHTML = `<style>${css}</style>`;
  document.body.innerHTML = '<div class="jini-chat-settings-dialog"><div class="jini-ui-tab-bar"></div></div>';
  const bar = getComputedStyle(document.querySelector('.jini-ui-tab-bar')!);
  expect(bar.overflowX).toBe('auto');
  expect(bar.overflowY).toBe('hidden');
  expect(bar.minWidth).toBe('0');
});
