import { randomUUID } from 'node:crypto';
import type { JSDOM } from 'jsdom';
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createDeckStore, createMemoryDeckPersistence, defaultDeckStyle, slideContent, type DeckRequest, type DecksBridge, type SlideContent, type SlideDeck,
} from '../src/slides.js';
import { createSlideDocuments, sanitizeSlide, sanitizeStyle } from '../src/slides/html.js';
import { CanvasTyping } from '../src/slides/react/CanvasTyping.js';
import { EditableHtmlSlide } from '../src/slides/react/EditableHtmlSlide.js';
import type { DocumentsUi } from '../src/slides/react/ports.js';
import { bindSlideTyping, type SlideTypingHost, type TypingRun } from '../src/slides/react/slide-typing.js';
import { registerSlideReview, type SlideToolRegistry } from '../src/slides/tools.js';
import { readField, writeField } from '../src/slides/typed-text.js';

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

const library = 'LIB:00000000-0000-4000-8000-000000000001';
const documents = createSlideDocuments({
  compileCss: async () => '',
  assets: { chart: async () => ({ series: 'Value', points: [] }), image: async () => new Uint8Array([0x89, 0x50]) },
});

const htmlContent = (html: string) => slideContent.parse({ layout: 'html', title: 'Designed', notes: '', html, chrome: false });
const deckOf = (content: SlideContent, style?: SlideDeck['style']): SlideDeck => ({
  id: 'deck', revision: 1, title: 'Deck', theme: 'paper', canUndo: false, ...(style && { style }),
  slides: [{ id: 'slide', content }],
});

/** The editable preview of a slide as a parsed document, with the typing handlers attached. */
async function typingPage(content: SlideContent, host: Partial<SlideTypingHost> = {}) {
  const html = await documents(deckOf(content), 0, undefined, { editable: true });
  const page = new Dom(html).window;
  const commits: SlideContent[] = [];
  const runs: TypingRun[] = [];
  const bound = bindSlideTyping(page.document, {
    content, canType: () => true, commit: (next) => commits.push(next), openRun: (run) => runs.push(run), ...host,
  });
  const find = (selector: string) => {
    const element = page.document.querySelector<HTMLElement>(selector);
    if (!element) throw new Error(`Nothing matches ${selector}`);
    return element;
  };
  const type = (selector: string, text: string) => {
    const element = find(selector);
    element.textContent = text;
    element.dispatchEvent(new page.Event('input', { bubbles: true }));
  };
  const press = (selector: string, key: string) => {
    const event = new page.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    find(selector).dispatchEvent(event);
    return event;
  };
  const html_ = () => {
    const last = commits.at(-1) ?? content;
    return last.layout === 'html' ? last.html : undefined;
  };
  return { page, html, bound, commits, runs, find, type, press, source: html_ };
}

// Deliberately untidy: nothing outside the typed words may be normalized when the slide is saved.
const untidy = `<!-- kept -->
<MAIN class='a  b'>
  <H1>Revenue grew</H1>
  <p title="1 > 0">Fish &amp; chips&nbsp;daily</p>
  <ul><li>Higher <strong>average</strong> order size</li></ul>
  <svg viewBox="0 0 10 10"><text x="1" y="5">Label</text></svg>
  <br/>
</MAIN>
`;

describe('editable previews', () => {
  it('marks each run of slide text with the exact source bytes it came from', async () => {
    const { page } = await typingPage(htmlContent(untidy));
    const stamped = [...page.document.querySelectorAll('[data-jini-text]')].flatMap((element) =>
      element.getAttribute('data-jini-text')!.split(' ').map((stamp) => {
        const [start, end] = stamp.split(':').map(Number);
        return [element.localName, untidy.slice(start, end)];
      }));
    expect(stamped).toEqual([
      ['h1', 'Revenue grew'], ['p', 'Fish &amp; chips&nbsp;daily'], ['li', 'Higher '], ['li', ' order size'],
      ['strong', 'average'], ['text', 'Label'],
    ]);
  });

  it('carries no editor marks unless asked, and drops marks the slide wrote itself', async () => {
    const spoofed = '<main data-jini-text="0:9:9" data-jini-field="title"><p data-jini-field="subtitle">Words</p></main>';
    expect(await documents(deckOf(htmlContent(untidy)), 0)).not.toContain('data-jini');
    const { page } = await typingPage(htmlContent(spoofed));
    expect(page.document.querySelectorAll('[data-jini-field]')).toHaveLength(0);
    expect([...page.document.querySelectorAll('[data-jini-text]')].map((element) => element.localName)).toEqual(['p']);
  });

  it('leaves headers, footers and their tokens read-only, even when they claim to be editable', async () => {
    const content = slideContent.parse({ layout: 'html', title: 'Designed', notes: '', html: '<p>Body</p>' });
    const chrome = {
      ...defaultDeckStyle,
      header: '<div data-jini-text="0:4:4"><span data-jini-field="title">{{deck}}</span></div>',
      footer: '<p data-jini-text="3:7:4">{{page}} of {{total}}</p>',
    };
    const html = await documents(deckOf(content, chrome), 0, undefined, { editable: true });
    const page = new Dom(html).window;
    const marked = [...page.document.querySelectorAll('[data-jini-text], [data-jini-field]')];
    expect(marked.map((element) => element.textContent)).toEqual(['Body']);
    expect(html).toContain('1 of 1');
  });

  it('does not mark text it could not write back without losing something', async () => {
    const { page } = await typingPage(htmlContent(
      `<p>one<!-- note -->two</p><div>three<script>x()</script>four</div><h2>${library}</h2><h3>safe</h3>`));
    expect([...page.document.querySelectorAll('[data-jini-text]')].map((element) => element.localName)).toEqual(['h3']);
  });

  it('keeps every way of running a script out of the editable document', async () => {
    const hostile = `<p onclick="parent.run()">Words</p><script>parent.run()</script>
      <iframe srcdoc="<script>parent.run()</script>"></iframe><a href="javascript:parent.run()">go</a>
      <svg onload="parent.run()"><script>parent.run()</script><text onmouseover="parent.run()">t</text></svg>
      <img src="x" onerror="parent.run()"><meta http-equiv="refresh" content="0;url=https://example.test">
      <object data="x"></object><form action="javascript:parent.run()"><button formaction="javascript:parent.run()">b</button></form>`;
    const { page, html } = await typingPage(htmlContent(hostile));
    expect(page.document.querySelectorAll('script, iframe, object, form, meta[http-equiv="refresh"]')).toHaveLength(0);
    const attributes = [...page.document.querySelectorAll('*')].flatMap((element) => [...element.attributes]);
    expect(attributes.filter(({ name }) => name.startsWith('on'))).toEqual([]);
    expect(html).not.toMatch(/javascript:|parent\.run/u);
    const policy = page.document.querySelector('meta[http-equiv="Content-Security-Policy"]')!.getAttribute('content')!;
    expect(policy).toContain("default-src 'none'");
    expect(policy).not.toContain('script-src');
  });

  it('marks the structured fields a slide shows without converting it to HTML', async () => {
    const content = { layout: 'two-column', title: 'T', notes: '', left: { heading: 'L', text: 'l' }, right: { heading: 'R', text: 'r' } } as const;
    const { page } = await typingPage(content);
    expect([...page.document.querySelectorAll('[data-jini-field]')].map((element) => element.getAttribute('data-jini-field')))
      .toEqual(['title', 'left.heading', 'left.text', 'right.heading', 'right.text']);
  });
});

describe('typing on a slide', () => {
  it('replaces only the typed words, however many times and in whatever order', async () => {
    const slide = await typingPage(htmlContent(untidy));
    expect(slide.bound).toBe(true);
    expect(slide.find('h1').getAttribute('contenteditable')).toBe('plaintext-only');

    slide.type('p', 'Fish <&> chips\u00a0daily "now"');
    slide.type('h1', 'Revenue grew a lot');
    slide.type('strong', 'median');
    expect(slide.source()).toBe(untidy
      .replace('Revenue grew', 'Revenue grew a lot')
      .replace('Fish &amp; chips&nbsp;daily', 'Fish &lt;&amp;&gt; chips&nbsp;daily "now"')
      .replace('average', 'median'));

    // Text between inline elements, and SVG labels, go through the overlay input.
    expect(slide.press('li', 'Enter').defaultPrevented).toBe(true);
    slide.find('text').dispatchEvent(new slide.page.MouseEvent('click', { bubbles: true }));
    const [item, label] = slide.runs;
    expect([item!.value, label!.value]).toEqual(['Higher', 'Label']);
    expect(item!.type('Much higher')).toBe('Much higher');
    expect(label!.type('Axis')).toBe('Axis');
    expect(slide.find('li').childNodes[0]!.nodeValue).toBe('Much higher ');
    expect(slide.source()).toBe(untidy
      .replace('Revenue grew', 'Revenue grew a lot')
      .replace('Fish &amp; chips&nbsp;daily', 'Fish &lt;&amp;&gt; chips&nbsp;daily "now"')
      .replace('average', 'median')
      .replace('Higher ', 'Much higher ')
      .replace('>Label<', '>Axis<'));
  });

  it('keeps the indentation around the words and only the non-breaking spaces the author used', async () => {
    const source = '<h1>\n    Title\n  </h1><p>Plain</p>';
    const slide = await typingPage(htmlContent(source));
    slide.type('h1', '\n    New title\n  ');
    slide.type('p', 'Plain\u00a0words');
    expect(slide.source()).toBe('<h1>\n    New title\n  </h1><p>Plain words</p>');
  });

  it('saves through the deck store and undoes back to the original bytes', async () => {
    const store = createDeckStore({
      storage: createMemoryDeckPersistence(), changed: () => {}, newId: randomUUID, sanitizer: { sanitizeSlide, sanitizeStyle },
    });
    const deck = store.create({ title: 'Deck', slides: [htmlContent(untidy)] });
    const [stored] = deck.slides;
    const original = (stored!.content as { html: string }).html;
    const slide = await typingPage(stored!.content);
    slide.type('h1', 'Costs & <margins>');
    const saved = store.edit({ type: 'update_slide', id: deck.id, revision: deck.revision, slideId: stored!.id, patch: slide.commits.at(-1)! });
    const expected = original.replace('Revenue grew', 'Costs &amp; &lt;margins&gt;');
    expect(expected).not.toBe(original);
    expect((store.get({ id: deck.id }).slides[0]!.content as { html: string }).html).toBe(expected);
    store.edit({ type: 'undo', id: deck.id, revision: saved.revision });
    expect((store.get({ id: deck.id }).slides[0]!.content as { html: string }).html).toBe(original);
  });

  it('patches the typed field of a structured slide and refuses what the field cannot hold', async () => {
    const content = { layout: 'bullets', title: 'Plan', notes: 'n', bullets: ['one', 'two'] } as const;
    const slide = await typingPage({ ...content, bullets: [...content.bullets] });
    slide.type('li:nth-of-type(2)', 'second');
    expect(slide.commits.at(-1)).toEqual({ ...content, bullets: ['one', 'second'] });
    slide.type('h1', 'x'.repeat(10_000));
    expect(slide.commits).toHaveLength(1);
    expect(slide.find('h1').textContent).toBe('Plan');
  });

  it('accepts nothing while the slide cannot be changed', async () => {
    let allowed = false;
    const slide = await typingPage(htmlContent('<h1>Title</h1><p>a <b>b</b></p>'), { canType: () => allowed });
    const before = new slide.page.Event('beforeinput', { bubbles: true, cancelable: true });
    slide.find('h1').dispatchEvent(before);
    expect(before.defaultPrevented).toBe(true);
    slide.type('h1', 'Changed');
    slide.press('p', 'Enter');
    expect([slide.commits, slide.runs, slide.find('h1').textContent]).toEqual([[], [], 'Title']);

    allowed = true;
    slide.press('p', ' ');
    allowed = false;
    expect(slide.runs[0]!.type('z')).toBe('a');
    expect(slide.commits).toEqual([]);
  });

  it('leaves the frame alone where its events cannot be heard', async () => {
    const page = new Dom('<h1 data-jini-field="title">Title</h1>').window;
    page.document.dispatchEvent = () => true;
    const content = { layout: 'title', title: 'Title', subtitle: '', notes: '' } as const;
    expect(bindSlideTyping(page.document, { content, canType: () => true, commit: () => {}, openRun: () => {} })).toBe(false);
    expect(page.document.querySelector('[contenteditable], style')).toBeNull();
  });

  it('reads and writes only fields the layout has', () => {
    const content = { layout: 'title', title: 'T', subtitle: 'S', notes: '' } as const;
    expect(writeField(content, 'subtitle', 'new')).toEqual({ ...content, subtitle: 'new' });
    expect(writeField(content, 'bullets.0', 'new')).toBe(content);
    expect(readField({ layout: 'bullets', title: 'T', bullets: ['a'], notes: '' }, 'bullets.1')).toBeUndefined();
    expect(readField(content, 'left.text')).toBeUndefined();
  });
});

it('asks for an editable document only when the preview request does', async () => {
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
  await preview(request);
  await preview({ ...request, editable: true });
  expect(seen).toEqual([[undefined], [undefined, { editable: true }]]);
});

describe('the editable stage', () => {
  let root: Root | undefined;
  afterEach(async () => {
    await act(async () => root?.unmount());
    root = undefined;
    window.document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const ui = { useT: () => (text: string) => text } as unknown as DocumentsUi;
  /** jsdom lays nothing out and loads no srcdoc: give the frame the document and width a browser would. */
  const loadFrames = (clientWidth: number) => {
    const pages = new WeakMap<Element, Document>();
    vi.spyOn(window.HTMLIFrameElement.prototype, 'contentDocument', 'get').mockImplementation(function frame(this: HTMLIFrameElement) {
      let page = pages.get(this);
      if (!page) {
        page = new Dom(this.getAttribute('srcdoc') ?? '').window.document;
        Object.defineProperty(page.documentElement, 'clientWidth', { value: clientWidth });
        pages.set(this, page);
      }
      return page;
    });
  };
  const stage = (content: SlideContent, edit: (next: SlideContent) => void = () => {}) => {
    const requests: DeckRequest[] = [];
    const bridge = { request: async (input: DeckRequest) => {
      requests.push(input);
      return documents(deckOf(content), 0, undefined, { editable: 'editable' in input && input.editable === true });
    } } as unknown as DecksBridge;
    const element = createElement(EditableHtmlSlide, {
      ui, bridge, content, deck: deckOf(content), index: 0, typing: { edit, disabled: false },
      useSlideFrameHook: () => ({ box: { current: null }, width: 480, visible: true }),
    });
    return { element, requests };
  };
  const render = async (element: ReactElement) => {
    const host = window.document.body.appendChild(window.document.createElement('main'));
    root = createRoot(host);
    await act(async () => root!.render(element));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    return host;
  };
  const enter = async (field: HTMLTextAreaElement, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new window.Event('input', { bubbles: true }));
  });

  it('shows the slide in a same-origin frame that may not run scripts, and keeps it while typing', async () => {
    loadFrames(960);
    const edits: SlideContent[] = [];
    const content = htmlContent('<p>Words</p>');
    const { element, requests } = stage(content, (next) => edits.push(next));
    const host = await render(element);
    const frame = host.querySelector('iframe')!;
    expect(frame.getAttribute('sandbox')).toBe('allow-same-origin');
    expect(requests).toEqual([{ type: 'preview', id: 'deck', revision: 1, slideId: 'slide', draft: undefined, editable: true }]);
    const words = frame.contentDocument!.querySelector('p')!;
    await act(async () => {
      words.textContent = 'More words';
      words.dispatchEvent(new (frame.contentDocument!.defaultView!.Event)('input', { bubbles: true }));
    });
    expect(edits).toEqual([{ ...content, html: '<p>More words</p>' }]);
    expect([host.querySelector('iframe'), requests.length]).toEqual([frame, 1]);
  });

  it('falls back to the read-only frame where the slide cannot be typed on safely', async () => {
    // A browser whose zoom does not reach inside the frame would put the caret in the wrong place.
    loadFrames(480);
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly report: (entries: unknown[]) => void) {}
      observe() { this.report([{ contentRect: { width: 480 } }]); }
      disconnect() {}
    });
    const host = await render(stage(htmlContent('<p>Words</p>')).element);
    const frame = host.querySelector('iframe')!;
    expect([frame.getAttribute('sandbox'), frame.hasAttribute('inert'), frame.getAttribute('srcdoc')!.includes('data-jini')])
      .toEqual(['', true, false]);
  });

  it('types into the drawn fields of a structured slide', async () => {
    const edits: SlideContent[] = [];
    const content = { layout: 'title', title: 'Title', subtitle: 'Sub', notes: '' } as const;
    const host = await render(createElement(CanvasTyping, {
      ui, content, theme: 'paper', typing: { edit: (next) => edits.push(next), disabled: false }, children: null,
    }));
    const names = () => [...host.querySelectorAll('button')].map((button) => button.getAttribute('aria-label'));
    expect(names()).toEqual(['Edit Slide title', 'Edit Subtitle']);
    await act(async () => host.querySelector('button')!.click());
    const field = host.querySelector('textarea')!;
    expect([field.value, field.getAttribute('aria-label'), names()]).toEqual(['Title', 'Slide title', ['Edit Subtitle']]);
    await enter(field, 'New\ntitle');
    expect(edits).toEqual([{ ...content, title: 'New title' }]);
    await act(async () => {
      field.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect([host.querySelector('textarea'), names()]).toEqual([null, ['Edit Slide title', 'Edit Subtitle']]);
  });

  it('offers no typing while the slide cannot be changed', async () => {
    const content = { layout: 'bullets', title: 'Plan', bullets: ['one'], notes: '' } as const;
    const host = await render(createElement(CanvasTyping, {
      ui, content: { ...content, bullets: ['one'] }, theme: 'paper', typing: { edit: () => {}, disabled: true }, children: null,
    }));
    expect([...host.querySelectorAll('button')].map((button) => [button.getAttribute('aria-label'), button.disabled]))
      .toEqual([['Edit Slide title', true], ['Edit Bullet 1', true]]);
  });
});
