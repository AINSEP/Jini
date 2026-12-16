import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAxeAudit, type AxeResults, type AxeRunner } from '../index.js';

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

function results(violations: AxeResults['violations']): AxeResults {
  return { violations };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('axe audit adapter', () => {
  it('runs the injected axe on the offline frame and maps violations', async () => {
    frameHarness();
    const run = vi.fn(async () => results([
      {
        id: 'color-contrast', impact: 'serious', help: 'Elements must meet minimum color contrast ratio thresholds',
        helpUrl: 'https://dequeuniversity.com/rules/axe/4.10/color-contrast',
        nodes: [{ target: ['[data-agent-element="hero"]'], failureSummary: 'Fix any of the following: contrast.' }],
      },
      { id: 'critical-rule', impact: 'critical', help: 'Critical rule', nodes: [{ html: '<button data-agent-element="save">' }] },
      { id: 'moderate-rule', impact: 'moderate', nodes: [] },
      { id: 'minor-rule', impact: 'minor', help: 'Minor rule' },
      { id: 'unknown-rule', impact: 'weird', help: '   ' },
      { id: 'null-rule', impact: null },
      { id: 'plain-rule', nodes: [{ target: ['#app'] }] },
    ]) as AxeResults);
    const axe: AxeRunner = { run };
    const audit = createAxeAudit({ document, resolveScreen, axe, options: { runOnly: ['wcag2a'] } }, { timeoutMs: 1_000 });
    await expect(audit({ screenId: 'start' })).resolves.toEqual([
      {
        id: 'color-contrast', impact: 'serious',
        message: 'Elements must meet minimum color contrast ratio thresholds Fix any of the following: contrast.',
        handle: 'hero', helpUrl: 'https://dequeuniversity.com/rules/axe/4.10/color-contrast',
      },
      { id: 'critical-rule', impact: 'critical', message: 'Critical rule', handle: 'save' },
      { id: 'moderate-rule', impact: 'moderate', message: 'The axe rule "moderate-rule" reported a problem.' },
      { id: 'minor-rule', impact: 'minor', message: 'Minor rule' },
      { id: 'unknown-rule', message: 'The axe rule "unknown-rule" reported a problem.' },
      { id: 'null-rule', message: 'The axe rule "null-rule" reported a problem.' },
      { id: 'plain-rule', message: 'The axe rule "plain-rule" reported a problem.' },
    ]);
    expect(run).toHaveBeenCalledWith(expect.anything(), { runOnly: ['wcag2a'] });
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('reports every violating node, not just the first', async () => {
    frameHarness();
    const run = vi.fn(async () => results([
      {
        id: 'image-alt', impact: 'critical', help: 'Images must have alternate text',
        nodes: [
          { target: ['[data-agent-element="hero"]'], failureSummary: 'Add alt.' },
          { html: '<img data-agent-element="logo">', failureSummary: 'Add alt.' },
          { target: ['#decoration'] },
        ],
      },
    ]) as AxeResults);
    await expect(createAxeAudit({ document, resolveScreen, axe: { run } })({ screenId: 'start' })).resolves.toEqual([
      { id: 'image-alt', impact: 'critical', message: 'Images must have alternate text Add alt.', handle: 'hero' },
      { id: 'image-alt', impact: 'critical', message: 'Images must have alternate text Add alt.', handle: 'logo' },
      { id: 'image-alt', impact: 'critical', message: 'Images must have alternate text' },
    ]);
  });

  it('returns no findings for a clean screen and defaults options', async () => {
    frameHarness();
    const run = vi.fn(async () => results([]));
    await expect(createAxeAudit({ document, resolveScreen, axe: { run } })({ screenId: 'start' })).resolves.toEqual([]);
    expect(run).toHaveBeenCalledWith(expect.anything(), {});
  });

  it('propagates a runner failure after removing the frame', async () => {
    frameHarness();
    const audit = createAxeAudit({ document, resolveScreen, axe: { run: async () => { throw new Error('axe exploded'); } } });
    await expect(audit({ screenId: 'start' })).rejects.toThrow('axe exploded');
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('stops before resolving a screen when the caller already cancelled', async () => {
    const resolve = vi.fn(resolveScreen);
    const controller = new AbortController();
    controller.abort();
    const audit = createAxeAudit({ document, resolveScreen: resolve, axe: { run: vi.fn() } });
    await expect(audit({ screenId: 'start' }, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(resolve).not.toHaveBeenCalled();
  });

  it('validates its limits when created', () => {
    const axe: AxeRunner = { run: vi.fn() };
    expect(() => createAxeAudit({ document, resolveScreen, axe }, { timeoutMs: 0 })).toThrow('positive integers');
    expect(createAxeAudit({ document, resolveScreen, axe }, { timeoutMs: 5 })).toBeDefined();
  });
});
