// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { createDomPageDriver } from '../dom-page-driver.js';

it('shares text and ancestor style reads within one discovery pass only', async () => {
  document.body.innerHTML = '<section data-agent-element="outer"><span data-agent-element="inner">Hello</span></section>';
  const driver = createDomPageDriver({ root: document.body, pages: {} });
  const style = vi.spyOn(window, 'getComputedStyle');
  const data = vi.spyOn(CharacterData.prototype, 'data', 'get');
  try {
    const found = await driver.findElements({});
    expect(found.map(item => item.label)).toEqual(['Hello', 'Hello']);
    expect({ styles: style.mock.calls.length, text: data.mock.calls.length }).toEqual({ styles: 4, text: 1 });
    document.body.firstElementChild!.setAttribute('hidden', '');
    expect(await driver.findElements({})).toEqual([]);
  } finally {
    style.mockRestore();
    data.mockRestore();
    document.body.replaceChildren();
  }
});
