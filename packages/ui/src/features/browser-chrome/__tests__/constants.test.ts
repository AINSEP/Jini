import { expect, it } from 'vitest';
import * as defaults from '../constants.js';

it('pins browser history, home and viewport defaults', () => {
  expect(defaults.EMPTY_URL).toBe('about:blank');
  expect(defaults.HISTORY_LIMIT).toBe(80);
  expect(defaults.DEFAULT_HISTORY_STORAGE_NAMESPACE).toBe('jini:browser-chrome:history');
  expect(defaults.HISTORY_SAVE_DEBOUNCE_MS).toBe(140);
  expect(defaults.DEFAULT_HOME_NAVIGATION_ENTRY).toEqual({ title: 'New Tab', url: 'about:blank' });
  expect(defaults.BROWSER_VIEWPORT_PRESETS).toEqual([
    { id: 'desktop', label: 'Desktop', title: 'Use the full browser tab size', width: null, height: null },
    { id: 'tablet', label: 'Tablet', title: 'Preview at 820px wide', width: 820, height: 1180 },
    { id: 'mobile', label: 'Mobile', title: 'Preview at 390px wide', width: 390, height: 844 },
  ]);
});
