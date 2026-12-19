import { afterEach, describe, expect, it, vi } from 'vitest';
import { contrastRatio, createBrowserLint } from '../index.js';

const html = '<!doctype html><html><head><title>Sample</title></head><body><p>Content</p></body></html>';
const viewport = { width: 200, height: 100 };

function frameHarness(load?: (doc: Document) => void) {
  const append = document.body.append.bind(document.body);
  return vi.spyOn(document.body, 'append').mockImplementation((...nodes) => {
    append(...nodes);
    const frame = nodes[0] as HTMLIFrameElement;
    const doc = frame.contentDocument!;
    // jsdom supplies the iframe document but does not parse srcdoc into it.
    doc.open();
    doc.write(frame.srcdoc);
    doc.close();
    load?.(doc);
    frame.dispatchEvent(new Event('load'));
  });
}

function resolveScreen() {
  return { html, viewport };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('contrast math', () => {
  it('parses hex, rgb, alpha and keyword colours into a WCAG ratio', () => {
    expect(contrastRatio('#000', '#fff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#777777', 'white')).toBeCloseTo(4.48, 1);
    expect(contrastRatio('rgba(0, 0, 0, 0.5)', '#ffffff')).toBeCloseTo(3.98, 1);
    expect(contrastRatio('rgb(0 0 0 / 0.5)', '#fff')).toBeCloseTo(3.98, 1);
    expect(contrastRatio('transparent', '#000')).toBeCloseTo(1, 5);
    expect(contrastRatio('#00000000', '#ffffff')).toBeCloseTo(1, 5);
    expect(contrastRatio('#000f', '#fff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#0008', '#fff')).toBeLessThan(21);
  });

  it('keeps fractional alpha instead of rounding it to opaque or transparent', () => {
    expect(contrastRatio('rgba(0, 0, 0, 0.25)', '#ffffff')).toBeCloseTo(1.83, 1);
    expect(contrastRatio('rgb(0 0 0 / 25%)', '#fff')).toBeCloseTo(1.83, 1);
  });

  it('refuses colours it cannot interpret instead of guessing', () => {
    expect(contrastRatio('var(--brand)', '#fff')).toBeUndefined();
    expect(contrastRatio('#fff', 'rgb(1, 2)')).toBeUndefined();
    expect(contrastRatio('#12345', '#fff')).toBeUndefined();
    expect(contrastRatio('rgb(a, b, c)', '#fff')).toBeUndefined();
    expect(contrastRatio('rgba(0, 0, 0, x)', '#fff')).toBeUndefined();
  });

  it('clamps out-of-range channels and keeps percentages finite', () => {
    // 300 and -5 clamp to 255 and 0, and 100% maps to 255, so this is pure red on white (1.05 / 0.2626).
    expect(contrastRatio('rgb(300, -5, 0)', 'rgb(100%, 100%, 100%)')).toBe(contrastRatio('rgb(255, 0, 0)', '#fff'));
    expect(contrastRatio('rgb(300, -5, 0)', 'rgb(100%, 100%, 100%)')).toBeCloseTo(1.05 / 0.2626, 5);
    expect(contrastRatio('rgba(0, 0, 0, 2)', '#fff')).toBeCloseTo(21, 5);
    expect(contrastRatio('rgba(0, 0, 0, -1)', '#fff')).toBeCloseTo(1, 5);
  });
});

describe('browser lint', () => {
  it('measures one handle in the offline frame and removes the frame', async () => {
    frameHarness(doc => {
      doc.body.innerHTML = '<div data-agent-element="card" style="color:#777777;background-color:#ffffff;font-size:16px">Text</div>';
    });
    const lint = createBrowserLint({ document, resolveScreen }, { timeoutMs: 1_000 });
    const result = await lint.contrast!({ screenId: 'start', handle: 'card' });
    expect(result?.ratio).toBeCloseTo(4.48, 1);
    expect(result?.largeText).toBe(false);
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('resolves the background from ancestors and defaults to white', async () => {
    frameHarness(doc => {
      doc.body.style.backgroundColor = '#000000';
      doc.body.innerHTML = '<div data-agent-element="light" style="color:#ffffff">Text</div><div data-agent-element="plain" style="color:#000000">Text</div>';
    });
    const lint = createBrowserLint({ document, resolveScreen });
    await expect(lint.contrast!({ screenId: 'start', handle: 'light' })).resolves.toMatchObject({ ratio: 21 });
    await expect(lint.contrast!({ screenId: 'start', handle: 'plain' })).resolves.toMatchObject({ ratio: 1 });
  });

  it('composites a translucent ancestor over the colours behind it', async () => {
    frameHarness(doc => {
      doc.body.style.backgroundColor = '#000000';
      doc.body.innerHTML = '<div style="background-color:rgba(255,255,255,0.5)"><div data-agent-element="card" style="color:#000000">Text</div></div>';
    });
    const result = await createBrowserLint({ document, resolveScreen }).contrast!({ screenId: 'start', handle: 'card' });
    expect(result?.ratio).toBeCloseTo(5.28, 1);
  });

  it('treats a transparent screen background as white', async () => {
    frameHarness(doc => {
      doc.body.innerHTML = '<div data-agent-element="plain" style="color:#000000">Text</div>';
    });
    await expect(createBrowserLint({ document, resolveScreen }).contrast!({ screenId: 'start', handle: 'plain' }))
      .resolves.toMatchObject({ ratio: 21, largeText: false });
  });

  it('classifies large text by size and weight', async () => {
    frameHarness(doc => {
      doc.body.innerHTML = [
        '<div data-agent-element="big" style="color:#777;font-size:24px">Text</div>',
        '<div data-agent-element="bold" style="color:#777;font-size:19px;font-weight:700">Text</div>',
        '<div data-agent-element="keyword" style="color:#777;font-size:19px;font-weight:bolder">Text</div>',
        '<div data-agent-element="normal" style="color:#777;font-size:19px;font-weight:500">Text</div>',
        '<div data-agent-element="unset" style="color:#777;font-size:medium">Text</div>',
        '<div data-agent-element="small-bold" style="color:#777;font-size:16px;font-weight:700">Text</div>',
      ].join('');
    });
    const lint = createBrowserLint({ document, resolveScreen });
    const large = async (handle: string) => (await lint.contrast!({ screenId: 'start', handle }))?.largeText;
    expect(await large('big')).toBe(true);
    expect(await large('bold')).toBe(true);
    expect(await large('keyword')).toBe(true);
    expect(await large('normal')).toBe(false);
    expect(await large('unset')).toBe(false);
    expect(await large('small-bold')).toBe(false);
  });

  it('returns undefined for an unparseable text colour', async () => {
    frameHarness(doc => {
      doc.body.innerHTML = '<div data-agent-element="card" style="color:var(--brand)">Text</div>';
    });
    await expect(createBrowserLint({ document, resolveScreen }).contrast!({ screenId: 'start', handle: 'card' })).resolves.toBeUndefined();
  });

  it('refuses a handle that is absent or duplicated', async () => {
    frameHarness(doc => {
      doc.body.innerHTML = '<p data-agent-element="same"></p><div data-agent-element="same"></div>';
    });
    const lint = createBrowserLint({ document, resolveScreen });
    await expect(lint.contrast!({ screenId: 'start', handle: 'same' })).rejects.toThrow('exactly one');
    await expect(lint.contrast!({ screenId: 'start', handle: 'absent' })).rejects.toThrow('exactly one');
  });

  it('refuses a frame without a window to measure', async () => {
    frameHarness(doc => {
      doc.body.innerHTML = '<div data-agent-element="card" style="color:#000">Text</div>';
      Object.defineProperty(doc, 'defaultView', { value: null, configurable: true });
    });
    await expect(createBrowserLint({ document, resolveScreen }).contrast!({ screenId: 'start', handle: 'card' }))
      .rejects.toThrow('no window');
  });

  it('stops before resolving a screen when the caller already cancelled', async () => {
    const resolve = vi.fn(resolveScreen);
    const controller = new AbortController();
    controller.abort();
    await expect(createBrowserLint({ document, resolveScreen: resolve }).contrast!({ screenId: 'start', handle: 'card' }, { signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(resolve).not.toHaveBeenCalled();
  });

  it('validates its limits when created', () => {
    expect(() => createBrowserLint({ document, resolveScreen }, { timeoutMs: 0 })).toThrow('positive integers');
    expect(() => createBrowserLint({ document, resolveScreen }, { timeoutMs: 1.5 })).toThrow('positive integers');
    expect(createBrowserLint({ document, resolveScreen }, { timeoutMs: 5 })).toBeDefined();
  });
});
