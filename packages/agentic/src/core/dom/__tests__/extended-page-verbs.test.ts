import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDomPageDriver, type DomPageDriverOptions } from '../dom-page-driver.js';
import { createDriverPagePort, createRendererPagePort } from '../page-port.js';
import { PAGE_CAPABILITIES } from '../../page-capabilities.js';

let root: HTMLElement;
const find = <T extends Element>(selector: string): T => root.querySelector<T>(selector)!;

beforeEach(() => {
  root = document.createElement('main');
  root.innerHTML = `
    <div data-agent-element="region" style="overflow-y:auto"><p>Ready to sync</p></div>
    <button data-agent-element="save" data-agent-role="button">Save</button>
    <input data-agent-element="entry">
    <input data-agent-element="check" type="checkbox">
    <div data-agent-element="drag-source" draggable="true">Item</div>
    <input data-agent-element="credential" type="password">
    <input data-agent-element="payment" autocomplete="cc-number">
    <input data-agent-element="otp" autocomplete="one-time-code">
    <input data-agent-element="attachment" type="file">
    <select data-agent-element="choice"><option>A</option><option>B</option></select>
    <div data-agent-private>Internal only</div>`;
  document.body.append(root);
});

afterEach(() => {
  root.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function page(options: DomPageDriverOptions = {}) {
  return createDriverPagePort({ driver: createDomPageDriver({ root, pages: {} }, options) });
}

function scrollBox(element: Element) {
  vi.spyOn(element, 'clientHeight', 'get').mockReturnValue(100);
  vi.spyOn(element, 'scrollHeight', 'get').mockReturnValue(500);
  return element;
}

function historyWith(previous = '/records', sameDocument = true) {
  const traverseTo = vi.fn(() => ({ committed: Promise.resolve(), finished: Promise.resolve() }));
  vi.stubGlobal('navigation', {
    currentEntry: { index: 1 },
    entries: () => [{ key: 'previous', url: previous, index: 0, sameDocument }],
    traverseTo,
  });
  return traverseTo;
}

function uploadFixture() {
  const file = new File(['host bytes'], 'attachment.txt');
  const input = find<HTMLInputElement>('[type=file]');
  // jsdom does not implement DataTransfer. Exercise assignment and both real DOM events.
  let files: File[] = [];
  vi.stubGlobal('DataTransfer', class {
    files: File[] = [];
    items = { add: (upload: File) => this.files.push(upload) };
  });
  Object.defineProperty(input, 'files', { get: () => files, set: (value: File[]) => { files = value; } });
  const resolveUpload = vi.fn(() => file);
  return { file, input, resolveUpload };
}

describe('page.scroll', () => {
  it('scrolls the page by default and a published region by half, top and bottom', async () => {
    const doc = scrollBox(document.scrollingElement ?? document.documentElement);
    const region = scrollBox(find('[data-agent-element=region]'));
    const { execute } = page();
    try {
      await expect(execute({ capabilityId: 'page.scroll', input: { direction: 'down' } })).resolves.toEqual({ scrolled: true });
      expect(doc.scrollTop).toBe(100);
      const scroll = (direction: string, amount: string) => execute({ capabilityId: 'page.scroll', input: { direction, amount, handle: 'region' } });
      await scroll('down', 'half');
      expect(region.scrollTop).toBe(50);
      await scroll('down', 'bottom');
      expect(region.scrollTop).toBe(400);
      await scroll('up', 'half');
      expect(region.scrollTop).toBe(350);
      await scroll('up', 'top');
      expect(region.scrollTop).toBe(0);
    } finally {
      doc.scrollTop = 0;
    }
  });

  it('refuses an unpublished or non-scrollable region', async () => {
    const { execute } = page();
    await expect(execute({ capabilityId: 'page.scroll', input: { direction: 'down', handle: 'missing' } })).rejects.toThrow(/no element published/);
    await expect(execute({ capabilityId: 'page.scroll', input: { direction: 'down', handle: 'save' } })).rejects.toThrow(/not scrollable/);
  });

  it('attributes scroll to the viewport when only a nested region can scroll', async () => {
    const doc = document.scrollingElement ?? document.documentElement;
    doc.scrollTop = 0;
    vi.spyOn(doc, 'clientHeight', 'get').mockReturnValue(100);
    vi.spyOn(doc, 'scrollHeight', 'get').mockReturnValue(100);
    const region = scrollBox(find('[data-agent-element=region]'));
    const { execute } = page();
    await expect(execute({ capabilityId: 'page.scroll', input: { direction: 'down' } })).resolves.toEqual({ scrolled: false });
    expect(doc.scrollTop).toBe(0);
    expect(region.scrollTop).toBe(0);
    await expect(execute({ capabilityId: 'page.scroll', input: { direction: 'down', handle: 'region' } })).resolves.toEqual({ scrolled: true });
    expect(region.scrollTop).toBe(100);
    expect(doc.scrollTop).toBe(0);
  });

  it('reports no movement for a zero-extent viewport', async () => {
    const doc = document.scrollingElement ?? document.documentElement;
    doc.scrollTop = 0;
    vi.spyOn(doc, 'clientHeight', 'get').mockReturnValue(0);
    vi.spyOn(doc, 'scrollHeight', 'get').mockReturnValue(0);
    await expect(page().execute({ capabilityId: 'page.scroll', input: { direction: 'down' } })).resolves.toEqual({ scrolled: false });
    expect(doc.scrollTop).toBe(0);
  });

  it('uses instant scrollTo and reports the measured movement or ignored effect', async () => {
    const region = scrollBox(find('[data-agent-element=region]'));
    const scrollTo = vi.fn((options: ScrollToOptions) => { region.scrollTop = options.top ?? 0; });
    Object.defineProperty(region, 'scrollTo', { value: scrollTo, configurable: true });
    const { execute } = page();
    await expect(execute({ capabilityId: 'page.scroll', input: { direction: 'down', amount: 'half', handle: 'region' } }))
      .resolves.toEqual({ scrolled: true });
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 50, behavior: 'instant' });
    expect(region.scrollTop).toBe(50);
    scrollTo.mockImplementation(() => {});
    await expect(execute({ capabilityId: 'page.scroll', input: { direction: 'down', amount: 'half', handle: 'region' } }))
      .resolves.toEqual({ scrolled: false });
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 100, behavior: 'instant' });
    expect(region.scrollTop).toBe(50);
  });

  it('reports movement when a page-scroll request is clamped at the boundary', async () => {
    const region = scrollBox(find('[data-agent-element=region]'));
    region.scrollTop = 390;
    await expect(page().execute({ capabilityId: 'page.scroll', input: { direction: 'down', handle: 'region' } }))
      .resolves.toEqual({ scrolled: true });
    expect(region.scrollTop).toBe(400);
  });

  it('reports no movement when scroll-snap restores the offset', async () => {
    const region = scrollBox(find('[data-agent-element=region]'));
    const scrollTo = vi.fn((options: ScrollToOptions) => {
      region.scrollTop = options.top ?? 0;
      region.scrollTop = 0;
    });
    Object.defineProperty(region, 'scrollTo', { value: scrollTo, configurable: true });
    await expect(page().execute({ capabilityId: 'page.scroll', input: { direction: 'down', handle: 'region' } }))
      .resolves.toEqual({ scrolled: false });
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 100, behavior: 'instant' });
    expect(region.scrollTop).toBe(0);
  });

  it('reports no movement when a published region is already at the requested boundary', async () => {
    const region = scrollBox(find('[data-agent-element=region]'));
    const { execute } = page();
    region.scrollTop = 0;
    await expect(execute({ capabilityId: 'page.scroll', input: { direction: 'up', amount: 'top', handle: 'region' } }))
      .resolves.toEqual({ scrolled: false });
    region.scrollTop = 400;
    await expect(execute({ capabilityId: 'page.scroll', input: { direction: 'down', amount: 'bottom', handle: 'region' } }))
      .resolves.toEqual({ scrolled: false });
    expect(region.scrollTop).toBe(400);
  });

  it('reports an unverified legacy driver that returns void', async () => {
    const driver = { ...createDomPageDriver({ root, pages: {} }), scroll: vi.fn(async () => {}) };
    await expect(createDriverPagePort({ driver }).execute({ capabilityId: 'page.scroll', input: { direction: 'down' } }))
      .resolves.toEqual({ scrolled: null });
  });
});

describe('page.press_key', () => {
  it('dispatches one key pair to focus or to the revealed handle, including Mod', async () => {
    const input = find<HTMLInputElement>('[data-agent-element=entry]');
    const button = find<HTMLButtonElement>('button');
    const reveal = vi.fn();
    Object.defineProperty(button, 'scrollIntoView', { value: reveal });
    input.focus();
    const events: [string, string, boolean][] = [];
    const listener = (event: KeyboardEvent) => events.push([event.type, event.key, event.ctrlKey || event.metaKey]);
    root.addEventListener('keydown', listener);
    root.addEventListener('keyup', listener);
    const { execute } = page();
    await expect(execute({ capabilityId: 'page.press_key', input: { key: 'Enter' } })).resolves.toEqual({ pressed: true });
    expect(document.activeElement).toBe(input);
    await execute({ capabilityId: 'page.press_key', input: { key: 'Mod+K', handle: 'save' } });
    expect(document.activeElement).toBe(button);
    expect(reveal).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });
    expect(events).toEqual([['keydown', 'Enter', false], ['keyup', 'Enter', false], ['keydown', 'k', true], ['keyup', 'k', true]]);
  });

  it.each(['credential', 'payment', 'otp'])('refuses keys on the %s field by handle and by focus', async handle => {
    const target = find<HTMLInputElement>(`[data-agent-element=${handle}]`);
    const onKey = vi.fn();
    target.addEventListener('keydown', onKey);
    const { execute } = page();
    await expect(execute({ capabilityId: 'page.press_key', input: { key: 'Enter', handle } })).rejects.toThrow(/refusing to press a key/);
    target.focus();
    await expect(execute({ capabilityId: 'page.press_key', input: { key: 'Enter' } })).rejects.toThrow(/refusing to press a key/);
    expect(onKey).not.toHaveBeenCalled();
  });

  it('refuses a sequence and focus outside the root', async () => {
    const { execute } = page();
    await expect(execute({ capabilityId: 'page.press_key', input: { key: 'Enter Tab' } })).rejects.toThrow(/one key/);
    await expect(execute({ capabilityId: 'page.press_key', input: { key: 'Enter' } })).rejects.toThrow(/focus.*outside/i);
  });

  it('rechecks the live field after focus handlers run', async () => {
    const target = find<HTMLInputElement>('[data-agent-element=entry]');
    const onKey = vi.fn();
    target.addEventListener('keydown', onKey);
    target.addEventListener('focus', () => { target.type = 'password'; });
    await expect(page().execute({ capabilityId: 'page.press_key', input: { key: 'Enter', handle: 'entry' } }))
      .rejects.toThrow(/refusing to press a key/);
    expect(onKey).not.toHaveBeenCalled();
  });
});

describe('page.go_back', () => {
  it('traverses exactly the inspected same-document entry', async () => {
    const back = historyWith(new URL('/records', window.location.href).href);
    await expect(page().execute({ capabilityId: 'page.go_back', input: {} })).resolves.toEqual({ wentBack: true });
    expect(back).toHaveBeenCalledExactlyOnceWith('previous');
  });

  it.each([['https://outside.invalid/', true], ['/records', false]] as const)(
    'refuses to traverse %s if its origin or document is unsafe', async (previous, sameDocument) => {
      const back = historyWith(previous, sameDocument);
      const uninspectedBack = vi.spyOn(window.history, 'back');
      await expect(page().execute({ capabilityId: 'page.go_back', input: {} })).rejects.toThrow(/same-origin app history/);
      expect(back).not.toHaveBeenCalled();
      expect(uninspectedBack).not.toHaveBeenCalled();
    },
  );

  it('refuses when the platform cannot inspect the preceding history entry', async () => {
    vi.stubGlobal('navigation', undefined);
    await expect(page().execute({ capabilityId: 'page.go_back', input: {} })).rejects.toThrow(/same-origin app history/);
  });
});

describe('page.wait_for', () => {
  it.each([{ text: 'Ready to sync' }, { handle: 'save' }, { role: 'button', name: 'Save' }])(
    'finds a visible target by %j', async target => {
      await expect(page().execute({ capabilityId: 'page.wait_for', input: { ...target, state: 'visible', timeoutMs: 100 } }))
        .resolves.toEqual({ status: 'found' });
    },
  );

  it('resolves hidden after a live DOM change', async () => {
    const result = page().execute({ capabilityId: 'page.wait_for', input: { handle: 'save', state: 'hidden', timeoutMs: 1_000 } });
    find<HTMLButtonElement>('button').hidden = true;
    await expect(result).resolves.toEqual({ status: 'found' });
  });

  it('times out at the cap and never matches private text', async () => {
    vi.useFakeTimers();
    const result = page().execute({ capabilityId: 'page.wait_for', input: { text: 'Internal only', state: 'visible', timeoutMs: 1_000_000 } });
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(result).resolves.toEqual({ status: 'timed_out' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([{}, { role: 'button' }, { name: 'Save' }, { text: 'Save', handle: 'save' }, { text: ' ' }])(
    'refuses an absent, partial or competing target %j', async target => {
      await expect(page().execute({ capabilityId: 'page.wait_for', input: { ...target, state: 'visible', timeoutMs: 100 } }))
        .rejects.toThrow(/exactly one/);
    },
  );

  it('aborts an in-flight wait and removes its deadline', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const result = page().execute({ capabilityId: 'page.wait_for', input: { handle: 'missing', state: 'visible', timeoutMs: 100 } }, { signal: controller.signal });
    expect(vi.getTimerCount()).toBe(1);
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('page.upload_file', () => {
  it('uses the host File, updates the input and emits input/change without echoing file metadata', async () => {
    const { file, input, resolveUpload } = uploadFixture();
    const events: string[] = [];
    input.addEventListener('input', () => events.push('input'));
    input.addEventListener('change', () => events.push('change'));
    const port = page({ resolveUpload });
    await expect(port.execute({ capabilityId: 'page.upload_file', input: { handle: 'attachment', fileRef: 'upload_1' } }))
      .resolves.toEqual({ uploaded: 'attachment' });
    expect(resolveUpload).toHaveBeenCalledExactlyOnceWith('upload_1');
    expect(input.files?.[0]).toBe(file);
    expect(events).toEqual(['input', 'change']);
  });

  it('does not advertise or invoke uploads without the host resolver', async () => {
    const port = page();
    expect(port.capabilityIds).not.toContain('page.upload_file');
    await expect(port.execute({ capabilityId: 'page.upload_file', input: { handle: 'attachment', fileRef: 'upload_1' } }))
      .rejects.toThrow(/does not offer/);
  });

  it('refuses paths and non-file targets before resolving a File', async () => {
    const { resolveUpload } = uploadFixture();
    const { execute } = page({ resolveUpload });
    await expect(execute({ capabilityId: 'page.upload_file', input: { handle: 'attachment', fileRef: '/home/user/file.txt' } }))
      .rejects.toThrow(/opaque file reference/);
    await expect(execute({ capabilityId: 'page.upload_file', input: { handle: 'entry', fileRef: 'upload_1' } }))
      .rejects.toThrow(/not a file input/);
    expect(resolveUpload).not.toHaveBeenCalled();
  });

  it.each(['abort', 'replacement'])('does not write a file after asynchronous %s', async mode => {
    const { file, input } = uploadFixture();
    let deliver!: (upload: File) => void;
    const pending = new Promise<File>(resolve => { deliver = resolve; });
    const controller = new AbortController();
    const resolveUpload = vi.fn(() => pending);
    const port = page({ resolveUpload });
    const result = port.execute({ capabilityId: 'page.upload_file', input: { handle: 'attachment', fileRef: 'upload_1' } }, { signal: controller.signal });
    await Promise.resolve();
    expect(resolveUpload).toHaveBeenCalledExactlyOnceWith('upload_1');
    if (mode === 'abort') {
      controller.abort();
      await expect(result).rejects.toMatchObject({ name: 'AbortError' });
      deliver(file);
      expect(input.files?.length).toBe(0);
      return;
    }
    input.replaceWith(input.cloneNode());
    deliver(file);
    await expect(result).rejects.toThrow(/target changed/);
    expect(input.files?.length).toBe(0);
  });
});

const extendedInputs = [
  { capabilityId: 'page.scroll', input: { direction: 'down', handle: 'region' } },
  { capabilityId: 'page.press_key', input: { key: 'Enter', handle: 'save' } },
  { capabilityId: 'page.go_back', input: {} },
  { capabilityId: 'page.wait_for', input: { text: 'missing', state: 'visible', timeoutMs: 10 } },
  { capabilityId: 'page.upload_file', input: { handle: 'attachment', fileRef: 'upload_1' } },
  { capabilityId: 'page.hover', input: { handle: 'save' } },
  { capabilityId: 'page.drag', input: { handle: 'drag-source', targetHandle: 'region' } },
  { capabilityId: 'page.set_checked', input: { handle: 'check', checked: true } },
  { capabilityId: 'page.clear', input: { handle: 'entry' } },
  { capabilityId: 'page.read_text', input: { handle: 'region' } },
  { capabilityId: 'page.screenshot', input: {} },
];

it.each(extendedInputs)('rejects pre-aborted $capabilityId before any page effect', async args => {
  const back = historyWith();
  const { input, resolveUpload } = uploadFixture();
  const controller = new AbortController();
  const region = scrollBox(find('[data-agent-element=region]'));
  const pressed = vi.fn();
  root.addEventListener('keydown', pressed);
  controller.abort();
  await expect(page({ resolveUpload }).execute(args, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  expect(region.scrollTop).toBe(0);
  expect(pressed).not.toHaveBeenCalled();
  expect(back).not.toHaveBeenCalled();
  expect(resolveUpload).not.toHaveBeenCalled();
  expect(input.files?.length).toBe(0);
});

const sampleInputs: Record<string, Record<string, unknown>> = {
  'page.find_elements': {}, 'page.query': { selector: 'button' }, 'page.highlight': { handle: 'save', durationMs: 1 },
  'page.scroll_to': { handle: 'save' }, 'page.click': { handle: 'save' },
  'page.fill': { handle: 'entry', text: 'hello' }, 'page.select_option': { handle: 'choice', option: 'B' },
  'page.navigate': { page: 'records' }, 'page.scroll': { direction: 'down', handle: 'region' },
  'page.press_key': { key: 'Escape', handle: 'save' }, 'page.go_back': {},
  'page.wait_for': { handle: 'save', state: 'visible', timeoutMs: 100 },
  'page.upload_file': { handle: 'attachment', fileRef: 'upload_1' },
  'page.hover': { handle: 'save' }, 'page.drag': { handle: 'drag-source', targetHandle: 'region' },
  'page.set_checked': { handle: 'check', checked: true }, 'page.clear': { handle: 'entry' },
  'page.read_text': { handle: 'region' }, 'page.screenshot': {},
};

it.each(['web', 'desktop'])('executes every PAGE_CAPABILITIES id through the real %s port', async host => {
  const { resolveUpload } = uploadFixture();
  const back = historyWith();
  scrollBox(find('[data-agent-element=region]'));
  const navigate = vi.fn(async () => {});
  const required = { root, pages: { records: { label: 'Records', navigate } } };
  const captureScreenshot = async () => ({ mime: 'image/png' as const, bytes: Uint8Array.of(1), width: 1, height: 1 });
  find('[data-agent-element=region]').addEventListener('dragover', event => event.preventDefault());
  const port = host === 'web'
    ? createDriverPagePort({ driver: createDomPageDriver(required, { resolveUpload }) })
    : createRendererPagePort(required, { driver: { resolveUpload }, captureScreenshot });
  expect(port.capabilityIds).toEqual(PAGE_CAPABILITIES.filter(({ id }) => host === 'desktop' || id !== 'page.screenshot').map(({ id }) => id));
  expect(Object.keys(sampleInputs).filter(id => host === 'desktop' || id !== 'page.screenshot').sort()).toEqual([...port.capabilityIds].sort());
  for (const capabilityId of port.capabilityIds) {
    await expect(port.execute({ capabilityId, input: sampleInputs[capabilityId]! })).resolves.not.toBeUndefined();
  }
  expect(navigate).toHaveBeenCalledTimes(1);
  expect(back).toHaveBeenCalledTimes(1);
  expect(resolveUpload).toHaveBeenCalledTimes(1);
});

it('does not widen a visitor publication with keyboard, history, upload or unpublished text', async () => {
  const { resolveUpload } = uploadFixture();
  root.dataset.agentPublication = 'rev';
  const port = page({ resolveUpload, publication: { revision: 'rev', elements: [{ handle: 'save', action: 'menu' }] } });
  expect(port.capabilityIds).not.toContain('page.press_key');
  expect(port.capabilityIds).not.toContain('page.go_back');
  expect(port.capabilityIds).not.toContain('page.upload_file');
  const wait = (text: string) => port.execute({ capabilityId: 'page.wait_for', input: { text, state: 'visible', timeoutMs: 0 } });
  await expect(wait('Save')).resolves.toEqual({ status: 'found' });
  await expect(wait('Ready to sync')).resolves.toEqual({ status: 'timed_out' });
});
