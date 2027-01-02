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
  assets: { chart: async () => ({ series: 'Value', points: [] }), image: async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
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
  const targets = bindSlideTyping(page.document, {
    content, current: () => commits.at(-1) ?? content, zoomed: true, canType: () => true,
    commit: (next) => commits.push(next), openRun: (run) => runs.push(run), ...host,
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
  return { page, html, targets, commits, runs, find, type, press, source: html_ };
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
  it('marks each run of slide text with the exact stretch of source it came from', async () => {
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
      // Removed markup leaves two text nodes side by side; a stray end tag makes the parser join them into one.
      '<p>one<!-- note -->two</p><div>three<script>x()</script>four</div><h2>five</span>six</h2><h3>safe</h3>'));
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
    expect(policy).toContain("base-uri 'none'");
    expect(policy).toContain("form-action 'none'");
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
    expect(slide.targets).toBeUndefined();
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

  it('refuses to write over a slide that was rewritten since the frame was drawn', async () => {
    const drawn = htmlContent('<h1>Title</h1><p>a <b>b</b></p>');
    let held = drawn;
    const slide = await typingPage(drawn, { current: () => held });
    slide.press('p', 'Enter');
    held = htmlContent('<h2>Rewritten by the assistant</h2><h1>Title</h1>');
    slide.type('h1', 'Changed');
    expect(slide.runs[0]!.type('z')).toBe('a');
    expect([slide.commits, slide.find('h1').textContent]).toEqual([[], 'Title']);
  });

  it('counts offsets the way JavaScript slices, past characters that take two units', async () => {
    const source = '<p>\u{1F600} smile \u{1D11E}</p><h1>Title \u{1F680}</h1>';
    const slide = await typingPage(htmlContent(source));
    slide.type('h1', 'Lift off \u{1F680}\u{1F680}');
    slide.type('p', '\u{1F642}');
    expect(slide.source()).toBe('<p>\u{1F642}</p><h1>Lift off \u{1F680}\u{1F680}</h1>');
  });

  it('keeps typed markup as words, in the source and in the stored slide', async () => {
    const slide = await typingPage(htmlContent('<h1>Title</h1>'));
    slide.type('h1', '<script>run()</script><img src=x onerror=run()> &amp;');
    const typed = slide.source()!;
    expect(typed).toBe('<h1>&lt;script&gt;run()&lt;/script&gt;&lt;img src=x onerror=run()&gt; &amp;amp;</h1>');
    expect(sanitizeSlide(slide.commits.at(-1)!)).toEqual(slide.commits.at(-1));
  });

  it('keeps typed tokens as the words they are, while real references still draw', async () => {
    const source = `<h1>Title</h1><img src="${library}">`;
    const slide = await typingPage(htmlContent(source));
    const words = `{{page}} of {{total}} ${library} LIB:00000000-0000-4000-8000-000000000002`;
    slide.type('h1', words);
    const images: string[] = [];
    const render = createSlideDocuments({ compileCss: async () => '', assets: {
      chart: async () => ({ series: 'Value', points: [] }),
      image: async (reference) => { images.push(reference); return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); },
    } });
    const chrome = { ...defaultDeckStyle, footer: '<p>{{title}}</p>' };
    const content = { ...slide.commits.at(-1)!, chrome: true, title: library } as SlideContent;
    const page = new Dom(await render(deckOf(content, chrome), 0, undefined, { editable: true })).window.document;
    expect(page.querySelector('h1')!.textContent).toBe(words);
    expect(page.querySelector('h1')!.hasAttribute('data-jini-text')).toBe(true);
    expect(page.querySelector('.jini-office-slide > p')!.textContent).toBe(library);
    expect(page.querySelector('img')!.getAttribute('src')).toMatch(/^data:image\/png/u);
    expect(images).toEqual([library]);
  });

  it('does not open text whose mark reads as something else in the source it holds', async () => {
    const html = await documents(deckOf(htmlContent('<h1>Title</h1>')), 0, undefined, { editable: true });
    for (const source of ['<h2>Other words</h2>', '<p></p>']) {
      const page = new Dom(html).window;
      const content = htmlContent(source);
      bindSlideTyping(page.document, { content, current: () => content, zoomed: true, canType: () => true, commit: () => {}, openRun: () => {} });
      expect(page.document.querySelector('[contenteditable]')).toBeNull();
    }
  });

  it('takes only the words of a paste and lets nothing be dropped', async () => {
    const slide = await typingPage(htmlContent('<h1>Title</h1>'));
    const inserted: unknown[][] = [];
    slide.page.document.execCommand = (...args: unknown[]) => { inserted.push(args); return true; };
    const send = (type: string, data?: Record<string, string>) => {
      const event = new slide.page.Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: data && { getData: (kind: string) => data[kind] ?? '' } });
      slide.find('h1').dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(send('paste', { 'text/html': '<b>bold</b>', 'text/plain': 'two\r\nlines' })).toBe(true);
    expect(send('paste', { 'text/html': '<img src=x>' })).toBe(true);
    expect(send('drop')).toBe(true);
    expect(inserted).toEqual([['insertText', false, 'two lines']]);
  });

  it('gives the editor the places to type over where the frame cannot take typing', async () => {
    const source = '<h1>Title</h1><p>a <b>b</b></p>';
    // Either CSS zoom does not reach inside the frame, or the frame reports none of its events.
    for (const zoomed of [false, true]) {
      const page = new Dom(await documents(deckOf(htmlContent(source)), 0, undefined, { editable: true })).window;
      if (zoomed) page.document.dispatchEvent = () => true;
      const commits: SlideContent[] = [];
      const content = htmlContent(source);
      const targets = bindSlideTyping(page.document, {
        content, current: () => commits.at(-1) ?? content, zoomed, canType: () => true,
        commit: (next) => commits.push(next), openRun: () => {},
      })!;
      expect(page.document.querySelector('[contenteditable], [tabindex]')).toBeNull();
      const [title, first, bold] = targets().map((target) => target.run());
      expect([title!.value, first!.value, bold!.value]).toEqual(['Title', 'a', 'b']);
      expect(title!.type('New title')).toBe('New title');
      expect(bold!.type('bee')).toBe('bee');
      expect((commits.at(-1) as { html: string }).html).toBe('<h1>New title</h1><p>a <b>bee</b></p>');
      expect(page.document.querySelector('h1')!.textContent).toBe('New title');
    }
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
  const enter = async (field: HTMLTextAreaElement | HTMLInputElement, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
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

  it('lays its own input over the text where CSS zoom does not reach inside the frame', async () => {
    loadFrames(480);
    const edits: SlideContent[] = [];
    const heading = '<h1 style="font-weight: 800; font-style: italic">Words</h1>';
    const host = await render(stage(htmlContent(heading), (next) => edits.push(next)).element);
    const frame = host.querySelector('iframe')!;
    // The frame takes no pointer or keys of its own, and is scaled from its real size.
    expect([frame.getAttribute('sandbox'), frame.hasAttribute('inert'), frame.style.transform, frame.style.zoom])
      .toEqual(['allow-same-origin', true, 'scale(0.5)', '']);
    const place = host.querySelector<HTMLButtonElement>('button.jini-office-slide-typing-target')!;
    expect(place.getAttribute('aria-label')).toBe('Edit Slide text');
    await act(async () => place.click());
    const field = host.querySelector('textarea')!;
    const under = frame.contentDocument!.querySelector('h1')!;
    expect([field.value, under.style.visibility]).toEqual(['Words', 'hidden']);
    expect([field.style.fontWeight, field.style.fontStyle]).toEqual(['800', 'italic']);
    await enter(field, 'More words');
    expect((edits.at(-1) as { html: string }).html).toBe(heading.replace('Words', 'More words'));
    expect(host.querySelector('iframe')).toBe(frame);
    await act(async () => { field.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(under.style.visibility).toBe('');
  });

  it('grows its input with the words and hides only the run under it until it closes', async () => {
    loadFrames(960);
    const edits: SlideContent[] = [];
    const source = '<p>Higher <b>average</b> size</p><svg viewBox="0 0 400 60"><text style="font-size: 40px">Label</text></svg>';
    const { element } = stage(htmlContent(source), (next) => edits.push(next));
    const host = await render(element);
    // As the editor does: what was typed comes back as the slide being shown.
    const type = async (field: HTMLInputElement, value: string) => {
      await enter(field, value);
      const next = edits.at(-1)!;
      await act(async () => root!.render(createElement(element.type, { ...element.props, deck: deckOf(next), content: next })));
    };
    const page = host.querySelector('iframe')!.contentDocument!;
    const paragraph = page.querySelector('p')!;
    const label = page.querySelector('text')!;
    // The view box draws the label at twice its computed size.
    Object.assign(label, { getScreenCTM: () => ({ a: 2, b: 0 }) });
    const open = async (element: Element) => {
      await act(async () => { element.dispatchEvent(new page.defaultView!.MouseEvent('click', { bubbles: true })); });
      return host.querySelector<HTMLInputElement>('input.jini-office-slide-typing-field')!;
    };
    const covered = (element: Element) => [...element.querySelectorAll<HTMLElement>('[style*="visibility"]')]
      .map((cover) => [cover.localName, cover.namespaceURI, cover.textContent]);
    const close = async (field: HTMLInputElement) => {
      await act(async () => { field.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    };

    const words = await open(paragraph);
    expect(covered(paragraph)).toEqual([['span', 'http://www.w3.org/1999/xhtml', 'Higher ']]);
    await close(words);
    expect([paragraph.innerHTML.includes('<span'), paragraph.textContent]).toEqual([false, 'Higher average size']);

    // jsdom lays nothing out, so the input is told how wide its text is: 10px a character in a 100px box.
    const sizes = {
      clientWidth: { configurable: true, get(this: HTMLInputElement) { return Number.parseFloat(this.style.width) - 4; } },
      offsetWidth: { configurable: true, get(this: HTMLInputElement) { return Number.parseFloat(this.style.width); } },
      scrollWidth: { configurable: true, get(this: HTMLInputElement) { return Math.max(this.value.length * 10, this.clientWidth); } },
    };
    Object.defineProperties(window.HTMLInputElement.prototype, sizes);
    try {
      const field = await open(label);
      expect(covered(label)).toEqual([['tspan', 'http://www.w3.org/2000/svg', 'Label']]);
      expect([field.style.fontSize, field.style.width]).toEqual(['40px', '160px']);
      await type(field, 'A label that is much longer');
      expect(field.style.width).toBe('278px');
      await type(field, 'Short');
      expect(field.style.width).toBe('160px');
      await close(field);
      expect([label.childElementCount, label.textContent]).toEqual([0, 'Short']);
    } finally {
      for (const name of Object.keys(sizes)) Reflect.deleteProperty(window.HTMLInputElement.prototype, name);
    }
    expect((edits.at(-1) as { html: string }).html).toBe(source.replace('>Label<', '>Short<'));
  });

  it('keeps the frame when only another slide changes, and redraws it when this one does', async () => {
    loadFrames(960);
    const content = htmlContent('<p>Words</p>');
    const { element, requests } = stage(content);
    const host = await render(element);
    const frame = host.querySelector('iframe');
    const again = async (next: SlideContent) => {
      const deck = { ...deckOf(next), revision: 2 };
      await act(async () => root!.render(createElement(element.type, { ...element.props, deck, content: deck.slides[0]!.content })));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    };
    await again({ ...content });
    expect([host.querySelector('iframe'), requests.length]).toEqual([frame, 1]);
    await again(htmlContent('<p>Rewritten</p>'));
    expect(requests).toHaveLength(2);
    expect(host.querySelector('iframe')).not.toBe(frame);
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
