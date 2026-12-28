import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CapturePageScreenshot } from '@jini-ai/core/contracts/site/agentic-dom';
import { PAGE_CAPABILITIES } from '../../page-capabilities.js';
import { createDomPageDriver, type DomPageDriverOptions } from '../dom-page-driver.js';
import { createDriverPagePort } from '../page-port.js';

let root: HTMLElement;

beforeEach(() => {
  root = document.createElement('main');
  root.innerHTML = `
    <button data-agent-element="menu">Menu</button>
    <ul data-agent-element="list">
      <li data-agent-element="first" draggable="true">First</li>
      <li data-agent-element="second">Second</li>
    </ul>
    <input data-agent-element="check" type="checkbox">
    <input data-agent-element="radio" type="radio">
    <button data-agent-element="switch" role="switch" aria-checked="false">Toggle</button>
    <input data-agent-element="entry" value="Draft">
    <textarea data-agent-element="notes">Notes</textarea>
    <div data-agent-element="editable" contenteditable>Rich draft</div>
    <article data-agent-element="region">Ready now
      <p hidden>hidden text</p><p data-agent-private>private text</p>
      <input data-agent-element="password" type="password" value="sensitive-password">
      <textarea data-agent-element="payment" autocomplete="cc-number">sensitive-payment</textarea>
      <div data-agent-element="otp" contenteditable autocomplete="one-time-code">sensitive-otp</div>
      <select name="secret_token"><option>sensitive-option</option></select>
    </article>`;
  document.body.append(root);
});

afterEach(() => {
  root.remove();
  vi.restoreAllMocks();
});

function node<T extends HTMLElement = HTMLElement>(handle: string): T {
  return root.querySelector<T>(`[data-agent-element="${handle}"]`)!;
}

function page(options: DomPageDriverOptions = {}, captureScreenshot?: CapturePageScreenshot) {
  const driver = createDomPageDriver({ root, pages: {} }, options);
  return createDriverPagePort({ driver }, { captureScreenshot });
}

describe('page.hover', () => {
  it('reveals a published handle and delivers pointer hover without clicking', async () => {
    const menu = node('menu');
    const events: string[] = [];
    for (const name of ['pointerover', 'pointerenter', 'pointermove', 'click']) {
      menu.addEventListener(name, event => events.push(event.type));
    }
    menu.scrollIntoView = vi.fn();
    await expect(page().execute({ capabilityId: 'page.hover', input: { handle: 'menu' } }))
      .resolves.toEqual({ hovered: 'menu' });
    expect(events).toEqual(['pointerover', 'pointerenter', 'pointermove']);
    expect(menu.scrollIntoView).toHaveBeenCalledOnce();
  });

  it('refuses an ambiguous published handle before pointer effects', async () => {
    root.append(node('menu').cloneNode(true));
    const effect = vi.fn();
    root.addEventListener('pointerover', effect);
    await expect(page().execute({ capabilityId: 'page.hover', input: { handle: 'menu' } })).rejects.toThrow(/more than one|ambiguous/i);
    expect(effect).not.toHaveBeenCalled();
  });
});

it('keeps pointer verbs off visitor drivers even when their targets are published', async () => {
  root.setAttribute('data-agent-publication', 'published');
  const driver = createDomPageDriver({ root, pages: {} }, { publication: { revision: 'published', elements: [
    { handle: 'menu', action: 'menu' },
    { handle: 'first', action: 'read' },
  ] } });

  expect((await driver.findElements({})).map(({ handle }) => handle)).toEqual(['menu', 'first']);
  expect(driver.hover).toBeUndefined();
  expect(driver.drag).toBeUndefined();
});

describe('page.drag', () => {
  it('delivers pointer and HTML drag events to the published source and destination', async () => {
    const events: string[] = [];
    for (const name of ['pointerdown', 'dragstart', 'pointermove', 'dragenter', 'dragover', 'drop', 'pointerup', 'dragend']) {
      root.addEventListener(name, event => {
        const handle = (event.target as HTMLElement).dataset.agentElement;
        events.push(`${event.type}:${handle}`);
        if (event.type === 'dragover') event.preventDefault();
      });
    }
    await expect(page().execute({ capabilityId: 'page.drag', input: { handle: 'first', targetHandle: 'second' } }))
      .resolves.toMatchObject({ method: 'drag-events' });
    expect(events).toEqual([
      'pointerdown:first', 'dragstart:first', 'pointermove:second', 'dragenter:second', 'dragover:second',
      'drop:second', 'pointerup:second', 'dragend:first',
    ]);
  });

  it('prefers the host reorder port for a zero-based final list position', async () => {
    const reorder = vi.fn(() => true);
    const dragstart = vi.fn();
    root.addEventListener('dragstart', dragstart);
    await expect(page({ reorder }).execute({
      capabilityId: 'page.drag', input: { handle: 'first', listHandle: 'list', index: 1 },
    })).resolves.toMatchObject({ method: 'host-reorder' });
    expect(reorder).toHaveBeenCalledWith({ handle: 'first', listHandle: 'list', index: 1 }, {});
    expect(dragstart).not.toHaveBeenCalled();
  });

  it('uses a published keyboard reorder shortcut without dispatching drag events', async () => {
    node('list').setAttribute('data-agent-keyboard-reorder', 'alt-arrow');
    node('first').tabIndex = 0;
    const key = vi.fn((event: KeyboardEvent) => event.preventDefault());
    node('first').addEventListener('keydown', key);
    const dragstart = vi.fn();
    root.addEventListener('dragstart', dragstart);
    await expect(page().execute({
      capabilityId: 'page.drag', input: { handle: 'first', listHandle: 'list', index: 1 },
    })).resolves.toMatchObject({ method: 'keyboard-reorder' });
    expect(key).toHaveBeenCalledWith(expect.objectContaining({ key: 'ArrowDown', altKey: true }));
    expect(dragstart).not.toHaveBeenCalled();
  });

  it('moves to a non-adjacent position through confirmed keyboard steps', async () => {
    const list = node('list');
    const source = node('first');
    list.insertAdjacentHTML('beforeend', '<li data-agent-element="third">Third</li>');
    list.setAttribute('data-agent-keyboard-reorder', 'alt-arrow');
    source.tabIndex = 0;
    source.addEventListener('keydown', event => {
      event.preventDefault();
      source.nextElementSibling?.after(source);
    });
    await expect(page().execute({
      capabilityId: 'page.drag', input: { handle: 'first', listHandle: 'list', index: 2 },
    })).resolves.toMatchObject({ method: 'keyboard-reorder' });
    expect(list.lastElementChild).toBe(source);
  });

  it('rejects an invalid list position or invented destination before dragging', async () => {
    const dragstart = vi.fn();
    root.addEventListener('dragstart', dragstart);
    const { execute } = page();
    await expect(execute({ capabilityId: 'page.drag', input: { handle: 'first', listHandle: 'list', index: 2 } }))
      .rejects.toThrow(/index|position/i);
    await expect(execute({ capabilityId: 'page.drag', input: { handle: 'first', targetHandle: '.second' } }))
      .rejects.toThrow(/published element handle/);
    expect(dragstart).not.toHaveBeenCalled();
  });
});

describe('page.set_checked', () => {
  it('exposes the visitor tool for published checkboxes, radios and switches only', async () => {
    root.dataset.agentPublication = 'published';
    node('switch').addEventListener('click', () => node('switch').setAttribute('aria-checked', 'true'));
    node('notes').insertAdjacentHTML('afterend', `
      <input type="checkbox" data-agent-element="disabled" disabled>
      <input type="checkbox" data-agent-element="unpublished">
      <button type="button" role="switch" name="secret_token" aria-checked="false" data-agent-element="protected">Protected</button>`);
    const port = page({ publication: { revision: 'published', elements: [
      { handle: 'check', action: 'fill' }, { handle: 'radio', action: 'fill' },
      { handle: 'switch', action: 'fill' }, { handle: 'entry', action: 'fill' },
      { handle: 'disabled', action: 'fill' }, { handle: 'protected', action: 'fill' },
    ] } });
    expect(port.capabilityIds).toContain('page.set_checked');
    const change = (handle: string) => port.execute({ capabilityId: 'page.set_checked', input: { handle, checked: true } });
    for (const handle of ['check', 'radio', 'switch']) {
      await expect(change(handle)).resolves.toEqual({ handle, checked: true, changed: true });
      expect(node<HTMLElement>(handle).style.outline).toBe('3px solid #e11d48');
    }
    for (const handle of ['entry', 'disabled', 'unpublished']) {
      await expect(change(handle)).rejects.toThrow(/Published action unavailable|no element published/i);
    }
    await expect(change('protected')).rejects.toThrow(/protected field/i);
    await expect(port.execute({ capabilityId: 'page.fill', input: { handle: 'check', text: 'false' } })).rejects.toThrow(/refusing to fill/i);
    expect(node<HTMLInputElement>('check').checked).toBe(true);
  });

  const protectedFieldError = {
    name: 'ToolInputError',
    message: 'Refusing to read or change the checked state of a protected field.',
  };

  it.each([true, false])('refuses a token checkbox when asked to set it to %s', async checked => {
    const checkbox = node<HTMLInputElement>('check');
    checkbox.name = 'api_token';
    checkbox.scrollIntoView = vi.fn();
    await expect(page().execute({ capabilityId: 'page.set_checked', input: { handle: 'check', checked } }))
      .rejects.toMatchObject(protectedFieldError);
    expect(checkbox.checked).toBe(false);
    expect(checkbox.scrollIntoView).not.toHaveBeenCalled();
  });

  it.each([
    ['name', true], ['id', true], ['aria-label', true], ['aria-label', false],
  ] as const)('refuses an ARIA switch with a protected %s when asked to set it to %s', async (attribute, checked) => {
    const toggle = node('switch');
    toggle.setAttribute(attribute, 'api_token');
    const click = vi.fn(() => toggle.setAttribute('aria-checked', 'true'));
    toggle.addEventListener('click', click);
    await expect(page().execute({ capabilityId: 'page.set_checked', input: { handle: 'switch', checked } }))
      .rejects.toMatchObject(protectedFieldError);
    expect(click).not.toHaveBeenCalled();
    expect(toggle.getAttribute('aria-checked')).toBe('false');
  });

  it('refuses to change a checkbox that becomes protected during reveal', async () => {
    const checkbox = node<HTMLInputElement>('check');
    // Revealing can change the field descriptor without replacing the DOM node.
    checkbox.scrollIntoView = () => { checkbox.name = 'api_token'; };
    await expect(page().execute({ capabilityId: 'page.set_checked', input: { handle: 'check', checked: true } }))
      .rejects.toMatchObject(protectedFieldError);
    expect(checkbox.checked).toBe(false);
  });

  it('withholds checked state when activation replaces the checkbox with a protected field', async () => {
    const checkbox = node<HTMLInputElement>('check');
    const replacement = checkbox.cloneNode() as HTMLInputElement;
    replacement.name = 'api_token';
    checkbox.addEventListener('click', () => queueMicrotask(() => checkbox.replaceWith(replacement)));
    await expect(page().execute({ capabilityId: 'page.set_checked', input: { handle: 'check', checked: true } }))
      .rejects.toMatchObject(protectedFieldError);
    expect(replacement.checked).toBe(false);
  });

  it.each(['check', 'radio', 'switch'])('sets %s explicitly and does not click again on a no-op', async handle => {
    const element = node(handle);
    const click = vi.fn(() => {
      if (handle === 'switch') element.setAttribute('aria-checked', 'true');
    });
    element.addEventListener('click', click);
    const { execute } = page();
    const args = { capabilityId: 'page.set_checked', input: { handle, checked: true } };
    await expect(execute(args)).resolves.toEqual({ handle, checked: true, changed: true });
    await expect(execute(args)).resolves.toEqual({ handle, checked: true, changed: false });
    expect(click).toHaveBeenCalledOnce();
  });

  it('explicitly clears a checked checkbox, an active switch, and a selected radio', async () => {
    const checkbox = node<HTMLInputElement>('check');
    const radio = node<HTMLInputElement>('radio');
    checkbox.checked = radio.checked = true;
    const toggle = node('switch');
    toggle.setAttribute('aria-checked', 'true');
    toggle.addEventListener('click', () => toggle.setAttribute('aria-checked', 'false'));
    const change = vi.fn();
    radio.addEventListener('change', change);
    const { execute } = page();
    for (const handle of ['check', 'radio', 'switch']) {
      await expect(execute({ capabilityId: 'page.set_checked', input: { handle, checked: false } }))
        .resolves.toEqual({ handle, checked: false, changed: true });
    }
    expect(checkbox.checked).toBe(false);
    expect(radio.checked).toBe(false);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(change).toHaveBeenCalledOnce();
  });
});

describe('page.clear', () => {
  it.each(['entry', 'notes', 'editable'])('empties %s via the normal input path', async handle => {
    const target = node<HTMLInputElement>(handle);
    const input = vi.fn();
    target.addEventListener('input', input);
    await expect(page().execute({ capabilityId: 'page.clear', input: { handle } }))
      .resolves.toMatchObject({ cleared: handle });
    expect(handle === 'editable' ? target.textContent : target.value).toBe('');
    expect(input).toHaveBeenCalledOnce();
  });

  it.each(['password', 'payment', 'otp'])('refuses to clear the protected %s field', async handle => {
    const target = node(handle);
    const input = vi.fn();
    target.addEventListener('input', input);
    await expect(page().execute({ capabilityId: 'page.clear', input: { handle } }))
      .rejects.toThrow(/refusing to clear/);
    expect(input).not.toHaveBeenCalled();
  });
});

describe('page.read_text', () => {
  it('bounds visible region text, marks it untrusted and pages through a redacted stream', async () => {
    const { execute } = page();
    const read = (cursor?: number) => execute({
      capabilityId: 'page.read_text', input: { handle: 'region', maxChars: 5, ...(cursor === undefined ? {} : { cursor }) },
    });
    await expect(read()).resolves.toEqual({ text: 'Ready', nextCursor: 5, untrustedFields: ['text'] });
    await expect(read(5)).resolves.toEqual({ text: ' now', untrustedFields: ['text'] });
  });

  it('caps the requested chunk and does not split a Unicode character at the cursor', async () => {
    node('region').textContent = 'a'.repeat(3_999) + '🪁rest';
    const { execute } = page();
    await expect(execute({ capabilityId: 'page.read_text', input: { handle: 'region', maxChars: 9_000 } }))
      .resolves.toEqual({ text: 'a'.repeat(3_999) + '🪁', nextCursor: 4_000, untrustedFields: ['text'] });
    await expect(execute({ capabilityId: 'page.read_text', input: { handle: 'region', cursor: 4_000 } }))
      .resolves.toMatchObject({ text: 'rest' });
  });

  it('reads a safe live field value without exposing a protected editor through a nested handle', async () => {
    node<HTMLInputElement>('entry').value = 'Live value';
    node('otp').insertAdjacentHTML('beforeend', '<span contenteditable="false"><span data-agent-element="otp-part">nested secret</span></span>');
    const { execute } = page();
    await expect(execute({ capabilityId: 'page.read_text', input: { handle: 'entry' } })).resolves.toMatchObject({ text: 'Live value' });
    await expect(execute({ capabilityId: 'page.read_text', input: { handle: 'otp-part' } })).resolves.toMatchObject({ text: '' });
  });

  it.each(['password', 'payment', 'otp'])('does not read the protected %s field directly', async handle => {
    await expect(page().execute({ capabilityId: 'page.read_text', input: { handle } }))
      .resolves.toMatchObject({ text: '' });
  });

  it('pages a multiline textarea value with its line breaks and spacing and warns it is not an editing source', async () => {
    node<HTMLTextAreaElement>('notes').value = '  Alpha\n    Beta\n  Gamma  ';
    const { execute } = page();
    const read = (cursor?: number) => execute({
      capabilityId: 'page.read_text', input: { handle: 'notes', maxChars: 10, ...(cursor === undefined ? {} : { cursor }) },
    });
    await expect(read()).resolves.toEqual({ text: '  Alpha\n  ', nextCursor: 10, untrustedFields: ['text'] });
    await expect(read(10)).resolves.toEqual({ text: '  Beta\n  G', nextCursor: 20, untrustedFields: ['text'] });
    await expect(read(20)).resolves.toEqual({ text: 'amma  ', untrustedFields: ['text'] });
    const readText = PAGE_CAPABILITIES.find(({ id }) => id === 'page.read_text');
    expect(readText?.description).toMatch(/whitespace/i);
    expect(readText?.description).toMatch(/line breaks/i);
    expect(readText?.description).toMatch(/editor source/i);
    expect(readText?.description).toMatch(/page\.fill/);
    expect(readText?.description).toMatch(/untrusted/i);
  });
});

describe('page.screenshot', () => {
  it('is absent without a host port and refuses a direct call', async () => {
    const port = page();
    expect(port.capabilityIds).not.toContain('page.screenshot');
    await expect(port.execute({ capabilityId: 'page.screenshot', input: {} })).rejects.toThrow(/does not offer/);
  });

  it('returns a native image block and capture description for a published handle', async () => {
    const capture = vi.fn<CapturePageScreenshot>(async () => ({ mime: 'image/png', bytes: Uint8Array.of(1, 2, 3), width: 12, height: 8 }));
    const port = page({}, capture);
    expect(port.capabilityIds).toContain('page.screenshot');
    await expect(port.execute({ capabilityId: 'page.screenshot', input: { handle: 'menu' } })).resolves.toEqual({
      content: [{ type: 'text', text: 'Captured the visible portion of "menu" (12 × 8).' },
        { type: 'image', mimeType: 'image/png', data: 'AQID' }],
    });
    expect(capture).toHaveBeenCalledWith({ handle: 'menu' }, {});
  });

  it('refuses unknown handles and oversized captures without returning pixels', async () => {
    const capture = vi.fn<CapturePageScreenshot>(async () => ({
      mime: 'image/png', bytes: new Uint8Array(1_500_001), width: 12, height: 8,
    }));
    const { execute } = page({}, capture);
    await expect(execute({ capabilityId: 'page.screenshot', input: { handle: 'missing' } })).rejects.toThrow(/no element published/i);
    expect(capture).not.toHaveBeenCalled();
    await expect(execute({ capabilityId: 'page.screenshot', input: { fullPage: true } })).rejects.toThrow(/size budget/);
    expect(capture).toHaveBeenCalledWith({ fullPage: true }, {});
  });
});

it('resolves an opaque screenshot reference through the host and never returns the token', async () => {
  const captureScreenshot: CapturePageScreenshot = async () => ({ mime: 'image/png', ref: 'frame-one', width: 2, height: 2 });
  const resolveScreenshot = vi.fn(async () => Uint8Array.of(1));
  const driver = createDomPageDriver({ root, pages: {} });
  const port = createDriverPagePort({ driver }, { captureScreenshot, resolveScreenshot });
  await expect(port.execute({ capabilityId: 'page.screenshot', input: {} })).resolves.toEqual({
    content: [{ type: 'text', text: 'Captured the viewport (2 × 2).' }, { type: 'image', mimeType: 'image/png', data: 'AQ==' }],
  });
  expect(resolveScreenshot).toHaveBeenCalledWith({ ref: 'frame-one' }, {});
});

describe('page.read_text content fidelity', () => {
  it('returns a multi-line field value across pages, without bidi or zero-width characters', async () => {
    const { execute } = page();
    const value = '# Title\n\n    indented  twice\n\ttab';
    node<HTMLInputElement>('entry').outerHTML = '<textarea data-agent-element="entry" data-agent-action="fill"></textarea>';
    node<HTMLTextAreaElement>('entry').value = value.replace('Title', 'Ti\u202Etle\u200B');
    const read = (cursor: number) => execute({ capabilityId: 'page.read_text', input: { handle: 'entry', maxChars: 10, cursor } }) as Promise<{ text: string; nextCursor?: number }>;
    let text = '';
    for (let cursor: number | undefined = 0; cursor !== undefined;) {
      const chunk = await read(cursor);
      text += chunk.text;
      cursor = chunk.nextCursor;
    }
    expect(text).toBe(value);
  });
});
