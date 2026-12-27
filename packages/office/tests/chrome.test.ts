// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { visibleCount } from '../src/chrome/fit.js';
import { ChromeMenu } from '../src/chrome/menu.js';

afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

describe('visibleCount', () => {
  const tool = { width: 32 };
  const separator = { width: 9, separator: true };

  it('keeps every item when the row is wide enough', () => {
    expect(visibleCount([tool, separator, tool], 73, 40)).toBe(3);
  });

  it('moves items from the right and leaves room for More tools', () => {
    expect(visibleCount([tool, tool, tool], 80, 40)).toBe(1);
  });

  it('never leaves a separator last', () => {
    expect(visibleCount([tool, separator, tool], 72, 40)).toBe(0 + 1);
  });
});

it('moves through a popup menu with the keyboard and returns focus on Escape', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const run = vi.fn();
  await act(async () => root.render(createElement(ChromeMenu, {
    label: 'File', trigger: 'File',
    items: [{ key: 'a', label: 'Rename', run }, { key: 's', separator: true }, { key: 'b', label: 'Trash', run: vi.fn() }],
  })));
  const trigger = host.querySelector('button')!;
  await act(async () => trigger.click());
  const [rename, trash] = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
  const press = (key: string) => act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });
  rename!.focus();
  await press('ArrowDown');
  expect(document.activeElement).toBe(trash);
  await press('ArrowDown');
  expect(document.activeElement).toBe(rename);
  await press('Escape');
  expect(document.activeElement).toBe(trigger);
  expect(host.querySelector('[role="menu"]')).toBeNull();
  await act(async () => trigger.click());
  await act(async () => host.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click());
  expect(run).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
});
