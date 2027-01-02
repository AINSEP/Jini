import { randomUUID } from 'node:crypto';
import type { JSDOM } from 'jsdom';
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createDeckStore, createMemoryDeckPersistence, defaultDeckStyle, slideContent, type DeckRequest, type DecksBridge, type SlideContent, type SlideDeck,
} from '../src/slides.js';
import { createSlideDocuments, sanitizeSlide, sanitizeStyle } from '../src/slides/html.js';
import { dragBox, placeInStyle } from '../src/slides/react/box-geometry.js';
import { useSlideDraft } from '../src/slides/react/deck-state.js';
import { EditableHtmlSlide } from '../src/slides/react/EditableHtmlSlide.js';
import type { DocumentsUi, SlideBoxGestureHandlers, SlideBoxGestures } from '../src/slides/react/ports.js';
import { registerSlideReview, type SlideToolRegistry } from '../src/slides/tools.js';

const { Dom, window } = await vi.hoisted(async () => {
  const { JSDOM: Constructor } = await import('jsdom');
  const dom = new Constructor('<!doctype html><body></body>', { url: 'https://example.test/', pretendToBeVisual: true });
  // React reads the DOM globals when it is first imported.
  for (const name of ['window', 'document', 'navigator', 'location', 'HTMLElement', 'Node', 'Element', 'MutationObserver'] as const) {
    Object.defineProperty(globalThis, name, { value: name === 'window' ? dom.window : dom.window[name], configurable: true, writable: true });
  }
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  return { Dom: Constructor, window: dom.window as unknown as JSDOM['window'] };
});

const documents = createSlideDocuments({
  compileCss: async () => '',
  assets: { chart: async () => ({ series: 'Value', points: [] }), image: async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
});

const htmlContent = (html: string) => slideContent.parse({ layout: 'html', title: 'Designed', notes: '', html, chrome: false });
const deckOf = (content: SlideContent, style?: SlideDeck['style']): SlideDeck => ({
  id: 'deck', revision: 1, title: 'Deck', theme: 'paper', canUndo: false, ...(style && { style }),
  slides: [{ id: 'slide', content }],
});

const boxed = 'position: absolute; left: 100px; top: 80px; width: 200px; height: 100px';
const moved = (left: number, top: number) => `position: absolute; width: 200px; height: 100px; left: ${left}px; top: ${top}px; right: auto; bottom: auto`;

describe('editable previews with boxes', () => {
  const marks = async (content: SlideContent, options: { editable: boolean; boxes?: boolean }, style?: SlideDeck['style']) => {
    const html = await documents(deckOf(content, style), 0, undefined, options);
    return [...new Dom(html).window.document.querySelectorAll('[data-jini-box]')].map((element) => {
      const [start, end] = element.getAttribute('data-jini-box')!.split(':').map(Number);
      return [element.localName, content.layout === 'html' ? content.html.slice(start, end) : ''];
    });
  };

  it('marks where each start tag sits in the slide source, only when boxes are asked for', async () => {
    const content = htmlContent(`<!-- kept -->\n<DIV class='a'  data-jini-box="0:1"><img alt="x > y" src="data:image/png;base64,AA"><p>One</p></DIV>`);
    expect(await marks(content, { editable: true, boxes: true })).toEqual([
      ['div', `<DIV class='a'  data-jini-box="0:1">`], ['img', '<img alt="x > y" src="data:image/png;base64,AA">'], ['p', '<p>'],
    ]);
    expect(await marks(content, { editable: true })).toEqual([]);
    expect(await marks(htmlContent('<p>a</p>'), { editable: false, boxes: true })).toEqual([]);
  });

  it('marks no header, footer, chart internals or elements the parser added', async () => {
    const content = htmlContent('<table><tr><td>a</td></tr></table><svg viewBox="0 0 1 1"><rect width="1" height="1"/></svg>');
    const chrome = { ...defaultDeckStyle, header: '<div data-jini-box="0:4">h</div>', footer: '<p>f</p>' };
    const names = (await marks({ ...content, chrome: true } as SlideContent, { editable: true, boxes: true }, chrome)).map(([name]) => name);
    expect(names).toEqual(['table', 'tr', 'td', 'svg']);
  });

  it('asks the renderer for box marks only when the preview request does', async () => {
    const seen: unknown[][] = [];
    const store = createDeckStore({
      storage: createMemoryDeckPersistence(), changed: () => {}, newId: randomUUID, sanitizer: { sanitizeSlide, sanitizeStyle },
    });
    const deck = store.create({ title: 'Deck', slides: [htmlContent('<p>a</p>')] });
    let preview!: (input: unknown) => unknown;
    const registry: SlideToolRegistry = { register: (tool) => {
      if (tool.id === 'deck.preview') preview = (input) => tool.apply(tool.input.parse(input), { actor: 'user' });
    } };
    registerSlideReview({
      registry, store, renderer: { capture: async () => '', render: async () => new Uint8Array() },
      markups: { save: () => {}, read: () => undefined } as never,
      documents: async (...args) => { seen.push(args.slice(2)); return ''; },
    });
    const request = { id: deck.id, revision: deck.revision, slideId: deck.slides[0]!.id };
    await preview({ ...request, editable: true, boxes: true });
    await preview({ ...request, boxes: true });
    expect(seen).toEqual([[undefined, { editable: true, boxes: true }], [undefined]]);
  });
});

describe('dragging a box', () => {
  const box = { x: 100, y: 80, width: 200, height: 100 };

  it('moves and resizes from each edge', () => {
    expect(dragBox(box, 'move', 10, -20)).toEqual({ x: 110, y: 60, width: 200, height: 100 });
    expect(dragBox(box, 'se', 10, 20)).toEqual({ x: 100, y: 80, width: 210, height: 120 });
    expect(dragBox(box, 'nw', 10, 20)).toEqual({ x: 110, y: 100, width: 190, height: 80 });
    expect(dragBox(box, 'n', 10, 20)).toEqual({ x: 100, y: 100, width: 200, height: 80 });
    expect(dragBox(box, 'w', -10, 20)).toEqual({ x: 90, y: 80, width: 210, height: 100 });
  });

  it('stops at the edges of the slide', () => {
    expect(dragBox(box, 'move', -500, 900)).toEqual({ x: 0, y: 440, width: 200, height: 100 });
    expect(dragBox(box, 'move', 900, -500)).toEqual({ x: 760, y: 0, width: 200, height: 100 });
    expect(dragBox(box, 'se', 900, 900)).toEqual({ x: 100, y: 80, width: 860, height: 460 });
    expect(dragBox(box, 'nw', -900, -900)).toEqual({ x: 0, y: 0, width: 300, height: 180 });
  });

  it('never gets smaller than sixteen pixels', () => {
    expect(dragBox(box, 'se', -900, -900)).toEqual({ x: 100, y: 80, width: 16, height: 16 });
    expect(dragBox(box, 'nw', 900, 900)).toEqual({ x: 284, y: 164, width: 16, height: 16 });
  });

  it('lets a box that already overhangs stay there, but go no further', () => {
    const over = { x: -40, y: 500, width: 200, height: 100 };
    expect(dragBox(over, 'move', -10, 10)).toEqual(over);
    expect(dragBox(over, 'move', 10, -10)).toEqual({ x: -30, y: 490, width: 200, height: 100 });
    expect(dragBox(over, 's', 0, 10)).toEqual(over);
  });

  it('leaves a box that is already smaller than the minimum as it is', () => {
    const thin = { x: 10, y: 10, width: 200, height: 2 };
    expect(dragBox(thin, 'e', 10, 50)).toEqual({ x: 10, y: 10, width: 210, height: 2 });
  });
});

describe('writing a box into its start tag', () => {
  it('replaces only the declarations it writes and keeps the rest of the tag as written', () => {
    expect(placeInStyle(`<DIV class='a'  style='left:1px; background: url("a;left:2.png") ; top : 3px' data-x=1>`, { left: '10px', top: '20px' }))
      .toBe(`<DIV class='a'  style="background: url(&quot;a;left:2.png&quot;); left: 10px; top: 20px" data-x=1>`);
  });

  it('adds a style to a tag that has none, before a self-closing slash too', () => {
    expect(placeInStyle('<img src=x.png>', { left: '1px' })).toBe('<img src=x.png style="left: 1px">');
    expect(placeInStyle('<div class="style=no" />', { left: '1px' })).toBe('<div class="style=no" style="left: 1px" />');
  });

  it('writes into the first of two style attributes, which is the one a browser reads', () => {
    expect(placeInStyle('<p STYLE=color:red style="x:1">', { top: '2px' })).toBe('<p style="color:red; top: 2px" style="x:1">');
  });

  it('keeps character references in the other declarations', () => {
    expect(placeInStyle('<p style="font-family: &quot;A &amp; B&quot;">', { top: '2px' }, (value) => value.replaceAll('&quot;', '"').replaceAll('&amp;', '&')))
      .toBe('<p style="font-family: &quot;A &amp; B&quot;; top: 2px">');
  });
});

it('keeps each drag as its own undo step, and a run of nudges as one', async () => {
  let api!: ReturnType<typeof useSlideDraft>;
  const Probe = ({ deck }: { deck: SlideDeck }) => { api = useSlideDraft(deck); return null; };
  const content = htmlContent('<p style="left: 0px">a</p>');
  const at = (left: number) => htmlContent(`<p style="left: ${left}px">a</p>`);
  const root = createRoot(window.document.body.appendChild(window.document.createElement('div')));
  await act(async () => root.render(createElement(Probe, { deck: deckOf(content) })));
  const edit = (next: SlideContent, step?: { place: string | undefined }) => act(async () => api.edit(next, step));
  await edit(at(1), { place: undefined });
  await edit(at(2), { place: undefined });
  await edit(at(3), { place: 'box:0' });
  await edit(at(4), { place: 'box:0' });
  const undone = async () => {
    await act(async () => api.undo());
    return api.draft?.content;
  };
  expect(await undone()).toEqual(at(2));
  expect(await undone()).toEqual(at(1));
  expect(await undone()).toBeUndefined();
  await act(async () => root.unmount());
});

describe('boxes on the editable stage', () => {
  let root: Root | undefined;
  afterEach(async () => {
    await act(async () => root?.unmount());
    root = undefined;
    window.document.body.replaceChildren();
    vi.restoreAllMocks();
  });
  const ui = { useT: () => (text: string) => text } as unknown as DocumentsUi;
  const pixels = (value: string) => Number.parseFloat(value) || 0;

  /** jsdom lays nothing out and loads no srcdoc: give the frame a document whose boxes sit where their styles say. */
  const loadFrames = (clientWidth: number) => {
    const pages = new WeakMap<Element, Document>();
    vi.spyOn(window.HTMLIFrameElement.prototype, 'contentDocument', 'get').mockImplementation(function frame(this: HTMLIFrameElement) {
      let page = pages.get(this);
      if (!page) {
        const loaded = new Dom(this.getAttribute('srcdoc') ?? '').window;
        page = loaded.document;
        Object.defineProperty(page.documentElement, 'clientWidth', { value: clientWidth });
        loaded.Element.prototype.getBoundingClientRect = function box(this: Element) {
          const { left, top, width, height } = loaded.getComputedStyle(this);
          const rect = { x: pixels(left), y: pixels(top), width: pixels(width), height: pixels(height) };
          return { ...rect, left: rect.x, top: rect.y, right: rect.x + rect.width, bottom: rect.y + rect.height } as DOMRect;
        };
        pages.set(this, page);
      }
      return page;
    });
  };

  const gestures = () => {
    let handlers: SlideBoxGestureHandlers | undefined;
    let attached = 0;
    let disposed = 0;
    const port: SlideBoxGestures = (_selection, next) => {
      handlers = next;
      attached += 1;
      return { dispose: () => { disposed += 1; } };
    };
    return { port, handlers: () => handlers!, live: () => attached - disposed };
  };

  type Options = { width?: number; frameWidth?: number; disabled?: boolean; boxes?: boolean };

  /** The stage as the editor drives it: what it commits comes back as the slide being shown. */
  async function stage(source: string, { frameWidth = 960, disabled = false, boxes = true }: Options = {}) {
    loadFrames(frameWidth);
    const fake = gestures();
    const content = htmlContent(source);
    const edits: { html: string; step: unknown }[] = [];
    const requests: DeckRequest[] = [];
    const bridge = { request: async (input: DeckRequest) => {
      requests.push(input);
      const { editable, boxes: marked, draft } = input as { editable?: boolean; boxes?: boolean; draft?: SlideContent };
      return documents(deckOf(draft ?? content), 0, undefined, { editable, boxes: marked });
    } } as unknown as DecksBridge;
    const host = window.document.body.appendChild(window.document.createElement('main'));
    root = createRoot(host);
    const show = (next: SlideContent) => createElement(EditableHtmlSlide, {
      ui, bridge, content: next, deck: deckOf(next), index: 0,
      typing: {
        disabled, ...(boxes && { boxes: fake.port }),
        edit: (changed: SlideContent, step?: { place: string | undefined }) => {
          edits.push({ html: (changed as { html: string }).html, step });
          root!.render(show(changed));
        },
      },
      useSlideFrameHook: () => ({ box: { current: null }, width: 480, visible: true }),
    }) as ReactElement;
    const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    await act(async () => root!.render(show(content)));
    await settle();
    const frame = () => host.querySelector('iframe')!;
    const inFrame = (selector: string) => frame().contentDocument!.querySelector<HTMLElement>(selector)!;
    const button = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
    const names = () => [...host.querySelectorAll('button[aria-label]')].map((element) => element.getAttribute('aria-label'));
    const click = async (element: Element) => act(async () => {
      const view = element.ownerDocument.defaultView as unknown as typeof window;
      element.dispatchEvent(new view.MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    const press = async (element: Element, key: string, init: KeyboardEventInit = {}) => act(async () => {
      const view = element.ownerDocument.defaultView as unknown as typeof window;
      element.dispatchEvent(new view.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
    });
    const drag = async (kind: Parameters<typeof dragBox>[1], dx: number, dy: number) => {
      await act(async () => fake.handlers().start());
      await act(async () => (kind === 'move' ? fake.handlers().move(dx, dy) : fake.handlers().resize(kind, dx, dy)));
      await act(async () => fake.handlers().end());
    };
    const type = async (selector: string, text: string) => act(async () => {
      const element = inFrame(selector);
      element.textContent = text;
      element.dispatchEvent(new (frame().contentDocument!.defaultView!.Event)('input', { bubbles: true }));
    });
    const rerender = async (next: SlideContent) => act(async () => root!.render(show(next)));
    return { host, content, edits, requests, fake, settle, frame, inFrame, button, names, click, press, drag, type, rerender,
      selection: () => host.querySelector<HTMLElement>('.jini-office-slide-box') };
  }

  const words = `<div id="a" style="${boxed}">Words</div><p id="flow">In the flow</p>`;

  it('changes nothing at all without the opt-in', async () => {
    const view = await stage(words, { boxes: false });
    expect(view.requests).toEqual([{ type: 'preview', id: 'deck', revision: 1, slideId: 'slide', draft: undefined, editable: true }]);
    expect(view.inFrame('[data-jini-box]')).toBeNull();
    await view.click(view.inFrame('#a'));
    expect([view.selection(), view.names()]).toEqual([null, []]);
  });

  it('offers only absolutely positioned boxes, and selects one by a click on the slide', async () => {
    const view = await stage(words);
    expect(view.requests[0]).toMatchObject({ editable: true, boxes: true });
    expect(view.names()).toEqual(['Select box: Words']);
    await view.click(view.inFrame('#flow'));
    expect([view.selection(), view.fake.live()]).toEqual([null, 0]);
    await view.click(view.inFrame('#a'));
    expect(view.names()).toEqual(['Select box: Words', 'Move box: Words', 'Resize box from the top left', 'Resize box from the top',
      'Resize box from the top right', 'Resize box from the right', 'Resize box from the bottom right', 'Resize box from the bottom',
      'Resize box from the bottom left', 'Resize box from the left']);
    // Frame coordinates scaled to the 480px the stage is drawn at.
    const { left, top, width, height } = view.selection()!.style;
    expect([left, top, width, height]).toEqual(['50px', '40px', '100px', '50px']);
    expect(view.fake.live()).toBe(1);
    // A box with words is dragged by its edges, so that its middle stays free for typing.
    expect(view.selection()!.querySelector('.jini-office-slide-box-surface')).toBeNull();
    await view.click(view.inFrame('#flow'));
    expect([view.selection(), view.fake.live()]).toEqual([null, 0]);
  });

  it('drags a box without words from anywhere inside it, and also finds one positioned by a stylesheet', async () => {
    const view = await stage(`<style>.pin { position: absolute }</style><div class="pin" id="a" style="left: 10px; top: 10px; width: 50px; height: 50px"></div>`);
    await view.click(view.inFrame('#a'));
    expect(view.button('Move box: div 1')).not.toBeNull();
    expect(view.selection()!.querySelector('.jini-office-slide-box-surface')).not.toBeNull();
  });

  it('offers no handles for a box that is transformed, or inside one', async () => {
    const view = await stage(`<div style="${boxed}; transform: rotate(3deg)"><div style="${boxed}">Inside</div></div>`);
    expect(view.names()).toEqual([]);
  });

  it('moves the box as it is dragged and writes the slide once, as its own undo step', async () => {
    const view = await stage(words);
    await view.click(view.inFrame('#a'));
    await act(async () => view.fake.handlers().start());
    // The stage draws the slide at half size, so 50 pixels of pointer are 100 on the slide.
    await act(async () => view.fake.handlers().move(20, 10));
    await act(async () => view.fake.handlers().move(50, 25));
    expect([view.inFrame('#a').style.left, view.inFrame('#a').style.top, view.edits]).toEqual(['200px', '130px', []]);
    expect(view.selection()!.style.left).toBe('100px');
    const frame = view.frame();
    await act(async () => view.fake.handlers().end());
    expect(view.edits).toEqual([{ html: words.replace(boxed, moved(200, 130)), step: { place: undefined } }]);
    await view.settle();
    // The frame already holds the change, so it is not drawn again.
    expect([view.frame(), view.requests.length]).toEqual([frame, 1]);
  });

  it('writes the new size when the box is resized', async () => {
    const view = await stage(words);
    await view.click(view.inFrame('#a'));
    await view.drag('se', 20, 10);
    expect(view.edits.at(-1)!.html).toBe(words.replace(boxed, 'position: absolute; left: 100px; top: 80px; width: 240px; height: 120px; right: auto; bottom: auto'));
  });

  it('writes nothing for a drag that ends where it began', async () => {
    const view = await stage(words);
    await view.click(view.inFrame('#a'));
    await view.drag('move', 0, 0);
    expect([view.edits, view.inFrame('#a').getAttribute('style')]).toEqual([[], boxed]);
  });

  it('keeps typing and moving aimed at the right places in the source, in any order', async () => {
    const source = `<div id="a" style="${boxed}">Words</div><div id="b" style="${boxed}">Other</div><p>Tail</p>`;
    const view = await stage(source);
    await view.type('#a', 'Many more words');
    await view.click(view.inFrame('#b'));
    await view.drag('move', 10, 10);
    await view.type('#b', 'Changed');
    await view.type('p', 'End');
    await view.click(view.inFrame('#a'));
    await view.drag('move', -10, -10);
    await view.type('#a', 'Words');
    expect(view.edits.at(-1)!.html).toBe(
      `<div id="a" style="${moved(80, 60)}">Words</div><div id="b" style="${moved(120, 100)}">Changed</div><p>End</p>`);
  });

  it('nudges with the arrow keys, further with Shift, and drops the selection with Escape', async () => {
    const view = await stage(words);
    await view.click(view.inFrame('#a'));
    await view.press(view.button('Move box: Words')!, 'ArrowRight');
    await view.press(view.button('Move box: Words')!, 'ArrowDown', { shiftKey: true });
    expect(view.edits).toEqual([
      { html: words.replace(boxed, moved(101, 80)), step: { place: expect.stringMatching(/^box:/u) } },
      { html: words.replace(boxed, moved(101, 90)), step: { place: view.edits[0]!.step && (view.edits[0]!.step as { place: string }).place } },
    ]);
    await view.press(view.button('Resize box from the right')!, 'ArrowLeft');
    expect(view.edits.at(-1)!.html).toContain('width: 199px');
    await view.press(view.button('Move box: Words')!, 'Escape');
    expect([view.selection(), view.fake.live()]).toEqual([null, 0]);
  });

  it('nudges from the slide itself, but leaves the arrow keys to the caret inside words', async () => {
    const source = `<div id="a" style="${boxed}"></div>`;
    const view = await stage(source);
    await view.click(view.inFrame('#a'));
    await view.press(view.inFrame('#a'), 'ArrowRight');
    expect(view.edits.map(({ html }) => html)).toEqual([source.replace(boxed, moved(101, 80))]);
    root!.unmount();
    window.document.body.replaceChildren();
    const typed = await stage(words);
    await typed.click(typed.inFrame('#a'));
    await typed.press(typed.inFrame('#a'), 'ArrowRight');
    expect(typed.edits).toEqual([]);
  });

  it('nudges the selected box from its button on the parent page', async () => {
    const view = await stage(`${words}<img id="b" alt="Logo" style="position: absolute; left: 0px; top: 0px; width: 40px; height: 40px">`, { frameWidth: 480 });
    const target = view.button('Select box: Words')!;
    await view.click(target);
    await view.press(view.button('Select box: Logo')!, 'ArrowRight');
    expect(view.edits).toEqual([]);
    await view.press(target, 'ArrowRight');
    expect(view.edits.at(-1)!.html).toContain(moved(101, 80));
  });

  it('puts the keyboard on the move handle when the selection is pressed, so that arrows then nudge', async () => {
    const view = await stage(words);
    await view.click(view.inFrame('#a'));
    const down = new window.Event('pointerdown', { bubbles: true, cancelable: true });
    await act(async () => { view.button('Resize box from the right')!.dispatchEvent(down); });
    expect([down.defaultPrevented, window.document.activeElement]).toEqual([true, view.button('Move box: Words')]);
  });

  it('names a box without words or a description by its tag and place among the boxes', async () => {
    const at = 'position: absolute; left: 0px; top: 0px; width: 40px; height: 40px';
    const view = await stage(`<div style="${at}"></div><div style="${at}" aria-label="Accent"></div><div style="${at}"></div>`);
    expect(view.names()).toEqual(['Select box: div 1', 'Select box: Accent', 'Select box: div 3']);
  });

  it('puts the move handle above the box, below one at the top of the slide, and inside one that fills it', async () => {
    const at = (top: number, height: number) => `<div id="a" style="position: absolute; left: 0px; top: ${top}px; width: 40px; height: ${height}px"></div>`;
    for (const [source, side] of [[at(200, 40), ''], [at(0, 40), ' is-below'], [at(0, 540), ' is-inside']] as const) {
      const view = await stage(source);
      await view.click(view.inFrame('#a'));
      expect(view.button('Move box: div 1')!.className).toBe(`jini-office-slide-box-grip${side}`);
      root!.unmount();
      window.document.body.replaceChildren();
    }
  });

  it('lets the pointer reach a box without words under a larger typing place, but never a smaller one', async () => {
    const shape = (id: string) => `<div id="${id}" style="${boxed}"></div>`;
    const text = (width: number) => `<p style="width: ${width}px; height: 100px">Text</p>`;
    const under = async (source: string) => {
      const view = await stage(source, { frameWidth: 480 });
      const [place, target] = [view.host.querySelector('.jini-office-slide-typing-target')!, view.button('Select box: div 1')!];
      // Later in the page is on top.
      const onTop = Boolean(place.compareDocumentPosition(target) & window.Node.DOCUMENT_POSITION_FOLLOWING);
      root!.unmount();
      window.document.body.replaceChildren();
      return onTop;
    };
    expect([await under(shape('a') + text(960)), await under(shape('a') + text(150))]).toEqual([true, false]);
  });

  it('keeps the selection through a redraw, as after Undo', async () => {
    const view = await stage(words);
    await view.click(view.inFrame('#a'));
    await view.drag('move', 10, 0);
    const frame = view.frame();
    await view.rerender(view.content);
    await view.settle();
    await view.settle();
    expect(view.frame()).not.toBe(frame);
    expect([view.selection()!.style.left, view.button('Move box: Words')]).toEqual(['50px', expect.anything()]);
  });

  it('writes nothing while the slide is about to be redrawn, and puts the box back', async () => {
    const view = await stage(words);
    await view.click(view.inFrame('#a'));
    await act(async () => view.fake.handlers().start());
    await act(async () => view.fake.handlers().move(50, 25));
    await view.rerender(htmlContent(`<div id="a" style="${boxed}">Rewritten elsewhere</div>`));
    await act(async () => view.fake.handlers().end());
    expect([view.edits, view.inFrame('#a').getAttribute('style')]).toEqual([[], boxed]);
  });

  it('takes no drag or nudge while the draft cannot be saved', async () => {
    const view = await stage(words, { disabled: true });
    await view.click(view.inFrame('#a'));
    expect(view.button('Move box: Words')!.disabled).toBe(true);
    await view.drag('move', 10, 10);
    expect([view.edits, view.inFrame('#a').getAttribute('style')]).toEqual([[], boxed]);
  });

  it('selects from the parent page where the frame takes no pointer', async () => {
    const view = await stage(words, { frameWidth: 480 });
    expect(view.frame().hasAttribute('inert')).toBe(true);
    const target = view.button('Select box: Words')!;
    expect(target.classList.contains('is-overlaid')).toBe(true);
    await view.click(target);
    await view.drag('move', 10, 10);
    expect(view.edits.at(-1)!.html).toBe(words.replace(boxed, moved(120, 100)));
    // Typing over a box selects it too.
    await view.press(view.button('Move box: Words')!, 'Escape');
    await view.click(view.host.querySelector('.jini-office-slide-typing-target')!);
    expect(view.selection()).not.toBeNull();
  });

  it('keeps the frame from taking the pointer while a handle is held', async () => {
    const view = await stage(words);
    await view.click(view.inFrame('#a'));
    const layer = view.host.querySelector('.jini-office-slide-html')!;
    await act(async () => { view.button('Move box: Words')!.dispatchEvent(new window.Event('pointerdown', { bubbles: true })); });
    expect(layer.hasAttribute('data-jini-dragging')).toBe(true);
    await act(async () => { window.dispatchEvent(new window.Event('pointerup')); });
    expect(layer.hasAttribute('data-jini-dragging')).toBe(false);
  });
});

describe('the interact.js adapter', () => {
  it('reports how far each handle has been dragged, and lets go of them all', async () => {
    type Listeners = Record<'start' | 'move' | 'end', (event: unknown) => void>;
    const bound: { element: Element; listeners: Listeners; released: boolean }[] = [];
    vi.doMock('interactjs', () => ({ default: (element: Element) => ({
      draggable: ({ listeners }: { listeners: Listeners }) => {
        const item = { element, listeners, released: false };
        bound.push(item);
        return { unset: () => { item.released = true; } };
      },
    }) }));
    const { interactBoxGestures } = await import('../src/slides/interact.js');
    const selection = window.document.createElement('span');
    selection.innerHTML = '<span data-jini-move></span><button data-jini-resize="se"></button><button>other</button>';
    const calls: unknown[][] = [];
    const attached = interactBoxGestures(selection, {
      start: () => calls.push(['start']), end: () => calls.push(['end']),
      move: (dx, dy) => calls.push(['move', dx, dy]), resize: (edge, dx, dy) => calls.push(['resize', edge, dx, dy]),
    });
    expect(bound.map(({ element }) => element)).toEqual([selection.children[0], selection.children[1]]);
    const at = { clientX: 30, clientY: 25, clientX0: 10, clientY0: 5 };
    for (const { listeners } of bound) {
      listeners.start(at);
      listeners.move(at);
      listeners.end(at);
    }
    expect(calls).toEqual([['start'], ['move', 20, 20], ['end'], ['start'], ['resize', 'se', 20, 20], ['end']]);
    attached.dispose();
    expect(bound.map(({ released }) => released)).toEqual([true, true]);
    vi.doUnmock('interactjs');
  });
});
