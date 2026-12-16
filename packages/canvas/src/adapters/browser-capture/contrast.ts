import { ToolInputError } from '@jini-ai/core';
import type { CanvasContrastResult, CanvasLintPort } from '../../ports.js';
import { captureDeadline } from './deadline.js';
import { createCaptureFrame, loadCaptureFrame, type CaptureViewport } from './frame.js';

export interface BrowserLintScreen {
  /** Authorized, script-free HTML at one exact revision. */
  readonly html: string;
  readonly viewport: CaptureViewport;
}

export interface BrowserLintEnvironment {
  readonly document: Document;
  /** The host alone resolves the authorized screen and revision. */
  readonly resolveScreen: (required: { readonly screenId: string }, options: { readonly signal: AbortSignal }) => BrowserLintScreen | Promise<BrowserLintScreen>;
}

export interface BrowserLintLimits {
  readonly timeoutMs?: number;
}

interface Rgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const OPAQUE_WHITE: Rgba = { r: 255, g: 255, b: 255, a: 1 };
const NAMED: Readonly<Record<string, string>> = { transparent: 'rgba(0,0,0,0)', white: '#ffffff', black: '#000000' };

function timeout(value: number | undefined): number {
  if (value === undefined) return DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(value) || value < 1) throw new ToolInputError({ message: 'Lint limits must be positive integers. Details: canvas.lint.limits' });
  return value;
}

function clamp(value: number): number {
  return Math.min(255, Math.max(0, value));
}

function channel(source: string): number {
  const value = source.trim();
  return Number.isFinite(Number.parseFloat(value))
    ? clamp(value.endsWith('%') ? Math.round(Number.parseFloat(value) * 2.55) : Math.round(Number.parseFloat(value)))
    : Number.NaN;
}

// Alpha is a fraction, not a 0-255 channel: keep it unrounded so 0.25 does not become 0.
function alphaChannel(source: string): number {
  const value = source.trim();
  const parsed = Number.parseFloat(value);
  if (!Number.isFinite(parsed)) return Number.NaN;
  return Math.min(1, Math.max(0, value.endsWith('%') ? parsed / 100 : parsed));
}

function rgbColor(body: string): Rgba | undefined {
  const parts = body.split(/[,/\s]+/u).filter(Boolean);
  if (parts.length !== 3 && parts.length !== 4) return undefined;
  const values = parts.slice(0, 3).map(channel);
  const alpha = parts[3] === undefined ? 1 : alphaChannel(parts[3]);
  if (!Number.isFinite(alpha) || values.some(value => !Number.isFinite(value))) return undefined;
  return { r: values[0]!, g: values[1]!, b: values[2]!, a: alpha };
}

function hexColor(hex: string): Rgba | undefined {
  const expanded = hex.length <= 4 ? [...hex].map(char => char + char).join('') : hex;
  if (expanded.length !== 6 && expanded.length !== 8) return undefined;
  const part = (start: number): number => Number.parseInt(expanded.slice(start, start + 2), 16);
  const alpha = expanded.length === 8 ? part(6) / 255 : 1;
  return { r: part(0), g: part(2), b: part(4), a: alpha };
}

/** Parse the computed colours browsers and jsdom report: hex, rgb()/rgba(), and the common keywords. */
export function parseColor(source: string): Rgba | undefined {
  const value = (NAMED[source.trim().toLowerCase()] ?? source.trim()).toLowerCase();
  const hex = /^#([0-9a-f]{3,8})$/u.exec(value)?.[1];
  if (hex !== undefined) return hexColor(hex);
  const body = /^rgba?\(([^)]*)\)$/u.exec(value)?.[1];
  return body === undefined ? undefined : rgbColor(body);
}

/** Composite a possibly translucent colour over an opaque backdrop. */
function flatten(color: Rgba, backdrop: Rgba): Rgba {
  const alpha = color.a + backdrop.a * (1 - color.a);
  const mix = (front: number, back: number): number => (front * color.a + back * backdrop.a * (1 - color.a)) / alpha;
  return { r: mix(color.r, backdrop.r), g: mix(color.g, backdrop.g), b: mix(color.b, backdrop.b), a: alpha };
}

function luminance({ r, g, b }: Rgba): number {
  const linear = (value: number): number => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function ratioOf(foreground: Rgba, background: Rgba): number {
  const backdrop = flatten(background, OPAQUE_WHITE);
  const text = flatten(foreground, backdrop);
  const values = [luminance(text), luminance(backdrop)].sort((left, right) => right - left);
  return (values[0]! + 0.05) / (values[1]! + 0.05);
}

/** WCAG contrast between two CSS colours, or undefined when either cannot be parsed. */
export function contrastRatio(foreground: string, background: string): number | undefined {
  const front = parseColor(foreground);
  const back = parseColor(background);
  return front && back ? ratioOf(front, back) : undefined;
}

function backgroundOf(node: Element, view: Window): Rgba {
  const layers: Rgba[] = [];
  for (let current: Element | null = node; current; current = current.parentElement) {
    const color = parseColor(view.getComputedStyle(current).backgroundColor);
    if (color && color.a > 0) layers.push(color);
  }
  // Composite outermost first so a translucent ancestor keeps the colours behind it.
  return layers.reverse().reduce((backdrop, layer) => flatten(layer, backdrop), OPAQUE_WHITE);
}

function largeText(style: CSSStyleDeclaration): boolean {
  const size = Number.parseFloat(style.fontSize);
  if (!Number.isFinite(size)) return false;
  const weight = Number.parseInt(style.fontWeight, 10);
  const bold = Number.isFinite(weight) ? weight >= 700 : /bold|bolder/iu.test(style.fontWeight);
  return size >= 24 || (bold && size >= 18.66);
}

function handleNode({ doc, handle }: { doc: Document; handle: string }): Element {
  const nodes = [...doc.querySelectorAll('[data-agent-element]')].filter(node => node.getAttribute('data-agent-element') === handle);
  if (nodes.length !== 1) throw new ToolInputError({ message: `Contrast needs exactly one element with handle "${handle}" on that screen. Details: canvas.lint.handle` });
  return nodes[0]!;
}

function measure({ node, view }: { node: Element; view: Window }): CanvasContrastResult | undefined {
  const style = view.getComputedStyle(node);
  const foreground = parseColor(style.color);
  if (!foreground) return undefined;
  const background = backgroundOf(node, view);
  return { ratio: ratioOf(foreground, background), largeText: largeText(style) };
}

/** Measure text contrast inside the same offline, script-free frame capture uses. */
export function createBrowserLint(environment: BrowserLintEnvironment, options: BrowserLintLimits = {}): CanvasLintPort {
  const timeoutMs = timeout(options.timeoutMs);
  return {
    contrast: async ({ screenId, handle }, { signal } = {}) => {
      const deadline = captureDeadline(timeoutMs, signal === undefined ? {} : { signal });
      try {
        deadline.check();
        const screen = await deadline.wait(Promise.resolve(environment.resolveScreen({ screenId }, { signal: deadline.signal })));
        const frame = createCaptureFrame({ document: environment.document, html: screen.html, viewport: screen.viewport });
        try {
          const doc = await loadCaptureFrame({ body: environment.document.body, frame, deadline });
          const view = doc.defaultView;
          if (!view) throw new ToolInputError({ message: `The offline lint frame for screen "${screenId}" has no window to measure styles. Details: canvas.lint.no-window` });
          return measure({ node: handleNode({ doc, handle }), view });
        } finally {
          frame.remove();
        }
      } finally {
        deadline.dispose();
      }
    },
  };
}
