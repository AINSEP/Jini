import { diagnosticLabel, rejectInput } from '../../commands/input.js';
import type { CanvasContrastSample } from '../../contracts.js';
import { maxContrastSamples, type CanvasAuditViolation, type CanvasLintPort } from '../../ports.js';
import { offlineTimeout, withOfflineDocument, type BrowserMeasureEnvironment } from './offline.js';

type Color = readonly [red: number, green: number, blue: number, alpha: number];
const transparent: Color = [0, 0, 0, 0];
const number = String.raw`(\d+(?:\.\d+)?)`;
const rgb = new RegExp(String.raw`^rgba?\(${number}, ${number}, ${number}(?:, ${number})?\)$`, 'u');

function color(value: string): Color | undefined {
  // Computed legacy sRGB serializes as rgb()/rgba(). Leave other color spaces unknown.
  const match = rgb.exec(value);
  if (!match) return undefined;
  const [, r, g, b, alpha = '1'] = match;
  return [Number(r) / 255, Number(g) / 255, Number(b) / 255, Number(alpha)];
}

function over(front: Color, back: Color): Color {
  const remainder = back[3] * (1 - front[3]);
  const alpha = front[3] + remainder;
  // Fully transparent layers carry no visible color.
  if (alpha === 0) return transparent;
  const mix = (channel: 0 | 1 | 2) => (front[channel] * front[3] + back[channel] * remainder) / alpha;
  return [mix(0), mix(1), mix(2), alpha];
}

function luminance([r, g, b]: Color): number {
  const linear = (value: number) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function unsupportedGroup(style: CSSStyleDeclaration): boolean {
  const layers = ['filter', 'backdrop-filter', 'mask-image'];
  return style.opacity !== '1' || style.mixBlendMode !== 'normal'
    || layers.some(property => style.getPropertyValue(property) !== 'none');
}

function backgroundLayer(style: CSSStyleDeclaration): Color | undefined {
  // Image paint and text clipping cannot be reduced to a solid background.
  if (style.backgroundImage !== 'none' || style.backgroundClip === 'text') return undefined;
  return color(style.backgroundColor);
}

function visibleText(element: Element, range: Range): boolean {
  for (const node of element.childNodes) {
    // Descendant text belongs to its own element, and collapsed text has no painted box.
    if (node.nodeType !== 3 || !node.textContent?.trim()) continue;
    range.selectNodeContents(node);
    const { width, height } = range.getBoundingClientRect();
    if (width > 0 && height > 0) return true;
  }
  return false;
}

interface Paint {
  readonly hidden: boolean;
  readonly unsupported: boolean;
  readonly background: Color | undefined;
}

function descendPaint(parent: Paint, style: CSSStyleDeclaration): Paint {
  const hidden = parent.hidden || style.opacity === '0' || style.display === 'none' || style.contentVisibility === 'hidden';
  const unsupported = parent.unsupported || unsupportedGroup(style);
  // A boxless element contributes no background layer.
  if (style.display === 'contents') return { ...parent, hidden, unsupported };
  const layer = backgroundLayer(style);
  // An opaque local layer hides ancestor paint. A translucent one needs a known backdrop.
  const background = layer?.[3] === 1 ? layer : layer && parent.background && over(layer, parent.background);
  return { hidden, unsupported, background };
}

function paintReader(view: Window, check: () => void) {
  const cache = new Map<Element, Paint>();
  return (element: Element, style: CSSStyleDeclaration): Paint => {
    const branch: Element[] = [];
    let parent: Element | null = element;
    while (parent && !cache.has(parent)) {
      check();
      branch.push(parent);
      parent = parent.parentElement;
    }
    let paint = (parent && cache.get(parent)) || { hidden: false, unsupported: false, background: transparent };
    for (const node of branch.reverse()) {
      paint = descendPaint(paint, node === element ? style : view.getComputedStyle(node));
      cache.set(node, paint);
    }
    return paint;
  };
}

function sample(handle: string, style: CSSStyleDeclaration, paint: Paint): CanvasContrastSample {
  const { background } = paint;
  const foreground = color(style.getPropertyValue('-webkit-text-fill-color') || style.color);
  // The transparent document canvas has no guaranteed color behind it.
  if (paint.unsupported || background?.[3] !== 1 || !foreground) return { handle, ratio: 'unknown' };
  const text = luminance(over(foreground, background));
  const backdrop = luminance(background);
  const ratio = (Math.max(text, backdrop) + 0.05) / (Math.min(text, backdrop) + 0.05);
  const largeText = Number.parseFloat(style.fontSize) >= (Number(style.fontWeight) >= 700 ? 14 * 96 / 72 : 24);
  return { handle, ratio, largeText };
}

function handledElements(doc: Document, check: () => void): Map<string, Element | null> {
  const handles = new Map<string, Element | null>();
  for (const element of doc.querySelectorAll('[data-agent-element]')) {
    check();
    const handle = element.getAttribute('data-agent-element')!;
    // A sample must be addressable without interpreting a handle as a selector.
    if (handle.trim() && handle.length <= 300 && !/\p{Cc}/u.test(handle)) {
      handles.set(handle, handles.has(handle) ? null : element);
    }
  }
  return handles;
}

function readContrast(doc: Document, screenId: string, check: () => void): CanvasContrastSample[] {
  const view = doc.defaultView;
  if (!view) throw new Error('The offline frame has no layout viewport.');
  const samples: CanvasContrastSample[] = [];
  const paintFor = paintReader(view, check);
  const range = doc.createRange();
  for (const [handle, element] of handledElements(doc, check)) {
    check();
    // An ambiguous handle cannot identify a finding.
    if (!element) continue;
    const style = view.getComputedStyle(element);
    const paint = paintFor(element, style);
    if (paint.hidden || style.visibility !== 'visible' || !visibleText(element, range)) continue;
    if (samples.length === maxContrastSamples) {
      rejectInput('canvas.lint.limit', `Screen ${diagnosticLabel(screenId)} exceeds 500 contrast samples.`);
    }
    samples.push(sample(handle, style, paint));
  }
  return samples;
}


export interface BrowserAuditPort {
  run(required: { readonly document: Document; readonly signal: AbortSignal }): Promise<readonly CanvasAuditViolation[]>;
}

export interface BrowserLintOptions {
  readonly timeoutMs?: number;
  readonly audit?: BrowserAuditPort;
}

/** Check visible direct text and optionally audit one authorized offline viewport. */
export function createBrowserLint(environment: BrowserMeasureEnvironment, { timeoutMs, audit }: BrowserLintOptions = {}): CanvasLintPort {
  const timeout = offlineTimeout(timeoutMs);
  return {
    check(request, { signal }) {
      return withOfflineDocument(environment, request, signal, timeout, async (doc, deadline) => {
        const samples = readContrast(doc, request.screenId, deadline.check);
        deadline.check();
        // An omitted adapter leaves audit coverage unavailable.
        if (!audit) return { contrast: true, samples };
        const violations = await audit.run({ document: doc, signal: deadline.signal });
        deadline.check();
        return { contrast: true, samples, audit: violations };
      }, 'lint');
    },
  };
}
