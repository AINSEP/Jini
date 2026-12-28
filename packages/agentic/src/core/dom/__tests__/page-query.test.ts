import { describe, expect, it } from 'vitest';
import { createRendererPagePort } from '../page-port.js';

function setup() {
  const root = document.createElement('main');
  root.innerHTML = `
    <button class="primary" data-agent-element="save">Save changes</button>
    <button class="primary" data-agent-element="private" data-agent-private>Secret</button>
    <button class="primary" data-agent-element="hidden" hidden>Hidden</button>
    <button class="primary">Unpublished</button>
    <div data-agent-element="notes">Public <span data-agent-private>confidential</span></div>
    <input data-agent-element="password" type="password" value="sensitive">
  `;
  document.body.replaceChildren(root);
  return createRendererPagePort({ root, pages: {} });
}

describe('page.query', () => {
  it('publishes discovery and returns only visible published controls for CSS', async () => {
    const port = setup();
    expect(port.capabilityIds).toContain('page.query');
    const result = await port.execute({ capabilityId: 'page.query', input: { selector: 'button.primary' } });
    expect(result).toEqual({
      elements: [{ handle: 'save', label: 'Save changes', labelTruncated: false, page: undefined, role: undefined }],
      truncated: false,
      untrustedFields: ['elements[].label'],
    });
  });

  it('searches visible public text without matching hidden text or form values', async () => {
    const port = setup();
    const search = (text: string) => port.execute({ capabilityId: 'page.query', input: { text } });
    await expect(search('SAVE Changes')).resolves.toMatchObject({ elements: [{ handle: 'save' }] });
    await expect(search('confidential')).resolves.toMatchObject({ elements: [] });
    await expect(search('sensitive')).resolves.toMatchObject({ elements: [] });
    await expect(port.execute({ capabilityId: 'page.query', input: { selector: 'input' } }))
      .resolves.toMatchObject({ elements: [] });
  });

  it('refuses ambiguous searches and selectors that could inspect protected state', async () => {
    const port = setup();
    const search = (input: Record<string, string>) => port.execute({ capabilityId: 'page.query', input });
    await expect(search({ text: 'save', selector: 'button' })).rejects.toThrow('Supply exactly one');
    await expect(search({ selector: 'input[value]' })).rejects.toThrow('Use a single CSS selector');
    await expect(search({ text: '   ' })).rejects.toThrow('1 to 500 characters');
  });
});
