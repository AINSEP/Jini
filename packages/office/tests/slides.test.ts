import BetterSqlite3 from 'better-sqlite3';
import { createChatDeckSpec } from '../src/slides/react/chat-deck.js';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { parseHTML } from 'linkedom';
import { createSlideRenderer } from '../src/slides/pptx.js';
import type { PptxSummary, SlideCapture } from '../src/slides/slide-ports.js';
import { readSlideText, slideTextScript, type SlideText } from '../src/slides/text-layer.js';
import { blankSlide, createDeckStore, createDeckPort, createMemoryDeckPersistence, pointsFrom, slidesHash, deckIdFromHash, presentationFromHash, OfficeError } from '../src/slides.js';
import { deckChannels, chatDeckComponentId } from '../src/slides/compatibility.js';
import { createSlideDocuments, compileSlideCss, sanitizeSlide, sanitizeSlideHtml, sanitizeStyle } from '../src/slides/html.js';
import { registerDeckCommands, registerSlideReview, type SlideToolRegistry } from '../src/slides/tools.js';
import { ensureSchema, openSlideDecks, openSlideMarkups, slidesMigrations, type SlidesSqlitePort } from '../src/slides/sqlite.js';

describe('Slides compatibility', () => {
  it('reopens legacy rows and commits each edit and history entry once', () => {
    using db = new DatabaseSync(':memory:');
    let changes = 0;
    const store = openSlideDecks({ db, changed: () => changes++ });
    const deck = store.create({ title: 'Original', slides: [blankSlide('title'), blankSlide('bullets')] });
    const [first, second] = deck.slides;
    expect(deck.slug).toBe('original');
    const moved = store.edit({ type: 'move_to', id: deck.id, revision: 1, slideId: second!.id, position: 1 });
    expect(moved.slides.map((slide) => slide.id)).toEqual([second!.id, first!.id]);
    expect(moved.revision).toBe(2);
    expect(store.edit({ type: 'rename', id: deck.id, revision: 2, title: deck.title }).revision).toBe(2);
    expect(() => store.edit({ type: 'rename', id: deck.id, revision: 1, title: 'Stale' }))
      .toThrow(expect.objectContaining({ code: 'stale-revision' }));
    const reopened = openSlideDecks({ db, changed: () => changes++ });
    const undone = reopened.edit({ type: 'undo', id: deck.id, revision: 2 });
    expect(undone).toEqual({ ...deck, revision: 3 });
    expect(changes).toBe(3);
  });

  it('uses typed refs and reopens a renamed deck through a saved slug', async () => {
    const storage = createMemoryDeckPersistence();
    const store = createDeckStore({ storage, newId: randomUUID, changed: () => {}, sanitizer: { sanitizeSlide, sanitizeStyle } });
    const port = createDeckPort({ store });
    const deck = await port.create({ title: 'Original', slides: [{ title: 'Designed', layout: 'html', html: '<p>Draft</p>' }] });
    const renamed = await port.edit({ type: 'rename', ref: deck.ref, expectedRevision: deck.revision, title: 'Next title' });
    expect(store.get({ id: deck.slug! })).toMatchObject({ id: deck.id, slug: renamed.slug, revision: 2 });
    await expect(port.preview({ ref: deck.ref, slideId: deck.slides[0]!.id })).rejects.toMatchObject({ code: 'missing-capability' });
    expect(await port.undo({ ref: deck.ref, expectedRevision: renamed.revision })).toMatchObject({ title: 'Original', revision: 3 });
  });

  it('keeps every deck tool and the deck.open alias on the host boundary', async () => {
    using db = new DatabaseSync(':memory:');
    const store = openSlideDecks({ db, changed: () => {} });
    const deck = store.create({ title: 'Open me' });
    const registrations = new Map<string, (input: unknown) => unknown>();
    const registry: SlideToolRegistry = { register: (tool) => registrations.set(tool.id,
      (input) => tool.apply(tool.input.parse(input), { actor: 'agent' })) };
    const documents = async () => '<p>Slide</p>';
    const renderer = { capture: async () => 'AAAA', render: async () => new Uint8Array() };
    registerDeckCommands({
      registry, store, documents, renderer,
      assets: { chart: async () => ({ series: 'Value', points: [] }), image: async () => new Uint8Array() },
      exportFile: async () => ({ libraryId: deck.id, name: 'Open me.pdf', reference: 'output', path: 'Open me.pdf' }),
      navigate: () => {}, setWorkspace: () => {},
    });
    registerSlideReview({ registry, store, documents, renderer, markups: openSlideMarkups(db) });
    expect([...registrations.keys()].sort()).toEqual([
      'add_slide', 'apply_theme', 'capture', 'chart', 'create', 'delete', 'duplicate_slide', 'export', 'get', 'image',
      'list', 'move_slide', 'move_to', 'open', 'present', 'preview', 'remove_slide', 'rename', 'save',
      'save_markup', 'set_style', 'undo', 'update_slide', 'duplicate', 'find', 'replace_text', 'history', 'restore',
    ].map((name) => `deck.${name}`).sort());
    expect(registrations.get('deck.open')?.({ deckId: deck.id })).toEqual({
      id: deck.id, slug: "open-me", title: deck.title, theme: deck.theme, revision: 1, canUndo: false, designed: false,
      slides: [{ id: deck.slides[0]!.id, title: deck.title, layout: 'title' }], route: slidesHash("open-me"),
    });
  });

  it('leaves the style key out of an outline when the deck has no shared style', async () => {
    using db = new DatabaseSync(':memory:');
    const store = openSlideDecks({ db, changed: () => {} });
    const [plain, styled] = [store.create({ title: 'Plain' }), store.create({ title: 'Styled', style: { footer: '<p>Foot</p>' } })];
    const tools = new Map<string, (input: unknown) => unknown>();
    registerDeckCommands({
      registry: { register: (tool) => tools.set(tool.id, (input) => tool.apply(tool.input.parse(input), { actor: 'agent' })) },
      store, documents: async () => '<p>Slide</p>',
      renderer: { capture: async () => 'AAAA', render: async () => new Uint8Array() },
      assets: { chart: async () => ({ series: 'Value', points: [] }), image: async () => new Uint8Array() },
      exportFile: async () => ({ libraryId: plain.id, name: 'Plain.pdf', reference: 'output', path: 'Plain.pdf' }),
      navigate: () => {}, setWorkspace: () => {},
    });
    const get = async (id: string) => await tools.get('deck.get')!({ id }) as { style?: unknown };

    expect(Object.hasOwn(await get(plain.id), 'style')).toBe(false);
    expect((await get(styled.id)).style).toEqual(styled.style);
  });

  it('keeps an overlay attached to its slide across revisions', () => {
    using db = new DatabaseSync(':memory:');
    const overlays = openSlideMarkups(db);
    const target = { id: 'deck', revision: 2, slideId: 'slide' };
    const dataUrl = 'data:image/png;base64,AAAA';
    overlays.save({ ...target, dataUrl, note: 'Explain this chart' });
    expect(overlays.get({ ...target, revision: 3 })).toEqual({ revision: 2, note: 'Explain this chart', data: dataUrl });
    expect(overlays.get({ ...target, slideId: 'different' })).toBeUndefined();
  });

  it('renders isolated authored content and compiled style', async () => {
    using db = new DatabaseSync(':memory:');
    const store = openSlideDecks({ db, changed: () => {} });
    const deck = store.create({ title: 'Quarterly', style: { footer: '<p>{{page}} of {{total}}</p>' }, slides: [{
      ...blankSlide('html'), layout: 'html', html: '<script>alert(1)</script><div class="bg-accent">Revenue</div>',
      section: '', footnote: '', chrome: true,
    }] });
    const documents = createSlideDocuments({ compileCss: compileSlideCss, assets: {
      chart: async () => ({ series: 'Revenue', points: [] }),
      image: async () => new Uint8Array(),
    } });
    const html = await documents(deck, 0);
    expect(html).toContain('Content-Security-Policy');
    expect(html).toContain('default-src \'none\'');
    expect(html).toContain('.bg-accent');
    expect(html).toContain('<p>1 of 1</p>');
    expect(html).not.toContain('<script>');
  });

  it('preserves neutral wire IDs and preserves deep links', () => {
    const slideId = '00000000-0000-4000-8000-000000000001';
    const route = `${slidesHash('quarterly')}/present/audience/${slideId}`;
    expect(deckIdFromHash(route)).toBe('quarterly');
    expect(presentationFromHash(route)).toEqual({ mode: 'audience', slideId });
    expect(deckChannels.request).toBe('office:slides:request');
    expect(deckChannels.changed).toBe('office:slides:changed');
    expect(chatDeckComponentId).toBe('OfficeSlideDeck');
  });

  it('uses the host component ID in the chat registration', () => {
    expect(createChatDeckSpec({ component: 'HostDeck' }).id).toBe('HostDeck');
  });

  it('retains chart header, labels and signed numeric values', () => {
    const chart = pointsFrom({ rows: 3, columns: 2, cells: [
      { row: 0, column: 1, value: 'Revenue' },
      { row: 1, column: 0, value: 'North' }, { row: 1, column: 1, value: 14 },
      { row: 2, column: 0, value: 'South' }, { row: 2, column: 1, value: '-9' },
    ] }, { reference: 'LIB:00000000-0000-4000-8000-000000000001', worksheet: 'Regions', range: 'A1:B3', headers: true });
    expect(chart).toEqual({ series: 'Revenue', points: [{ label: 'North', value: 14 }, { label: 'South', value: -9 }] });
  });
});

describe('Slides SQLite workspace storage', () => {
  it('binds an injected port without running migrations', () => {
    const summary = { id: 'deck', revision: 2, title: 'Injected', theme: 'paper', slideCount: 1 };
    const list = vi.fn(() => [summary]);
    const port: SlidesSqlitePort = {
      exec: vi.fn(),
      prepare: vi.fn((sql) => ({
        all: sql.includes('ORDER BY rowid') ? list : () => [],
        get: () => undefined,
        run: () => ({ changes: 0, lastInsertRowid: 0 }),
      })),
    };
    const store = openSlideDecks({ port, workspaceId: 'editorial', changed: vi.fn() });
    expect(store.list()).toEqual([summary]);
    expect(list).toHaveBeenCalledWith('editorial');
    expect(port.exec).not.toHaveBeenCalled();
  });

  it('opens a host-owned better-sqlite3 connection directly', () => {
    const port = new BetterSqlite3(':memory:');
    try {
      const workspaceId = 'host';
      ensureSchema(port);
      const store = openSlideDecks({ port, workspaceId, changed: vi.fn() });
      const deck = store.create({ title: 'Host deck' });
      expect(store.get({ id: deck.id })).toEqual(deck);
      store.deleteDeck({ deckId: deck.id, workspaceId, expectedRevision: deck.revision });
      expect(store.list()).toEqual([]);
    } finally {
      port.close();
    }
  });

  it('migrates legacy data to default and isolates slug, alias, list and edit queries', () => {
    using db = new DatabaseSync(':memory:');
    db.exec(slidesMigrations[0].sql);
    db.exec('ALTER TABLE office_slide_decks ADD COLUMN slug TEXT');
    const history = JSON.stringify([]);
    const draft = JSON.stringify({ title: 'Shared title', theme: 'paper', slides: [] });
    db.prepare('INSERT INTO office_slide_decks VALUES (?, 1, ?, ?, ?)').run('legacy', draft, history, 'shared-title');
    db.prepare('INSERT INTO office_slide_deck_aliases VALUES (?, ?)').run('legacy-alias', 'legacy');
    db.prepare('INSERT INTO office_slide_review_markups VALUES (?, ?, ?, ?, ?)')
      .run('legacy', 'legacy-slide', 1, 'data:image/png;base64,AAAA', 'Legacy markup');
    db.exec(slidesMigrations[1].sql);
    ensureSchema(db);

    const shared = { port: db, changed: vi.fn() };
    const legacy = openSlideDecks({ ...shared, workspaceId: 'default' });
    const other = openSlideDecks({ ...shared, workspaceId: 'other' });
    expect(legacy.get({ id: 'legacy-alias' })).toMatchObject({ id: 'legacy', revision: 1 });
    expect(other.list()).toEqual([]);
    expect(() => other.get({ id: 'legacy-alias' })).toThrow(expect.objectContaining({ code: 'not-found' }));
    expect(() => other.edit({ type: 'rename', id: 'legacy', revision: 1, title: 'Wrong workspace' }))
      .toThrow(expect.objectContaining({ code: 'not-found' }));
    const newDeck = other.create({ title: 'Shared title' });
    expect(newDeck.slug).toBe('shared-title');
    expect(other.get({ id: 'shared-title' }).id).toBe(newDeck.id);
    expect(legacy.get({ id: 'shared-title' }).id).toBe('legacy');
    expect(legacy.list().map(({ id }) => id)).toEqual(['legacy']);
    expect(other.list().map(({ id }) => id)).toEqual([newDeck.id]);
    const target = { id: 'legacy', slideId: 'legacy-slide', revision: 1 };
    expect(openSlideMarkups(db).get(target)?.note).toBe('Legacy markup');
    expect(openSlideMarkups({ port: db, workspaceId: 'other' }).get(target)).toBeUndefined();

    legacy.deleteDeck({ deckId: 'legacy-alias', workspaceId: 'default', expectedRevision: 1 });
    expect(db.prepare('SELECT * FROM office_slide_deck_aliases').all()).toEqual([]);
    expect(openSlideMarkups(db).get(target)).toBeUndefined();
    expect(other.get({ id: 'shared-title' })).toEqual(newDeck);
  });

  it('runs the slug migration on a fresh schema and preserves renamed addresses across workspaces', () => {
    using db = new DatabaseSync(':memory:');
    for (const migration of slidesMigrations) db.exec(migration.sql);
    ensureSchema(db);
    const shared = { port: db, changed: vi.fn() };
    const first = openSlideDecks({ ...shared, workspaceId: 'first' });
    const second = openSlideDecks({ ...shared, workspaceId: 'second' });
    for (const store of [first, second]) {
      const deck = store.create({ title: 'Original' });
      const updated = store.edit({ type: 'rename', id: deck.id, revision: deck.revision, title: 'Updated' });
      expect(store.get({ id: 'original' })).toEqual(updated);
      expect(store.create({ title: 'Original' }).slug).toBe('original-2');
    }
  });

  it('delegates deletion to the trash port using the canonical deck ID and revision', () => {
    using db = new DatabaseSync(':memory:');
    const trash = vi.fn(() => false);
    const store = openSlideDecks({ db, changed: vi.fn(), trash });
    const deck = store.create({ title: 'Shared deck' });
    const target = { deckId: deck.slug!, workspaceId: 'default', expectedRevision: deck.revision };
    expect(() => store.deleteDeck(target)).toThrow(expect.objectContaining({ code: 'stale-delete-revision' }));
    expect(store.get({ id: deck.id })).toEqual(deck);
    trash.mockReturnValue(true);
    store.deleteDeck(target);
    expect(trash).toHaveBeenLastCalledWith({ ...target, deckId: deck.id });
  });

  it('checks workspace and revision before deleting the deck and its markup', () => {
    using port = new DatabaseSync(':memory:');
    ensureSchema(port);
    const workspaceId = 'editorial';
    const changed = vi.fn();
    const store = openSlideDecks({ port, workspaceId, changed });
    const deck = store.create({ title: 'Initial' });
    const deckId = deck.id;
    const slideId = deck.slides[0]!.id;
    const updated = store.edit({ type: 'rename', id: deckId, revision: 1, title: 'Current' });
    const overlays = openSlideMarkups({ port, workspaceId });
    const markup = { id: deckId, slideId, revision: updated.revision, note: 'Keep until deleted', dataUrl: 'data:image/png;base64,AAAA' };
    overlays.save(markup);
    const otherOverlays = openSlideMarkups({ port, workspaceId: 'other' });
    expect(otherOverlays.get(markup)).toBeUndefined();
    otherOverlays.save({ ...markup, note: 'Other workspace' });

    expect(() => store.deleteDeck({ deckId, workspaceId: 'other', expectedRevision: updated.revision }))
      .toThrow(expect.objectContaining({ code: 'not-found' }));
    expect(() => store.deleteDeck({ deckId, workspaceId, expectedRevision: 1 }))
      .toThrow(expect.objectContaining({ code: 'stale-delete-revision', message: 'This deck changed. Load the latest revision before deleting it.' }));
    expect(store.get({ id: deckId })).toEqual(updated);
    expect(overlays.get(markup)).toEqual({ revision: updated.revision, data: markup.dataUrl, note: markup.note });
    expect(changed).toHaveBeenCalledTimes(2);

    store.deleteDeck({ deckId, workspaceId, expectedRevision: updated.revision });
    expect(store.list()).toEqual([]);
    expect(() => store.get({ id: deckId })).toThrow(expect.objectContaining({ code: 'not-found' }));
    expect(overlays.get(markup)).toBeUndefined();
    expect(otherOverlays.get(markup)?.note).toBe('Other workspace');
    expect(changed).toHaveBeenCalledTimes(3);
  });
});

const titleBox: SlideText = { pictureText: false, boxes: [{
  x: 96, y: 48, w: 480, h: 60, align: 'left', lineHeight: 60,
  runs: [{ text: 'Quarterly review', font: '"DM Sans", sans-serif', size: 48, bold: true, italic: false, underline: false,
    color: '1C1F1D', alpha: 1, spacing: 0 }],
}] };

it('keeps underlined and struck text in slide HTML', () => {
  const html = '<p><u>one</u> <s>two</s> <ins>three</ins> <del>four</del></p>';
  expect(sanitizeSlide({ layout: 'html', html, title: '', notes: '', section: '', footnote: '', chrome: true })).toMatchObject({ html });
});

it('keeps the text of passive unknown tags and removes active elements whole', () => {
  const clean = (html: string) => sanitizeSlideHtml(html);
  expect(clean('<p><a href="javascript:alert(1)" onclick="alert(1)">Read <font color="red">more</font></a></p>'))
    .toBe('<p>Read more</p>');
  expect(clean('<my-card onmouseover="alert(1)"><p onclick="alert(1)">Hi</p></my-card>')).toBe('<p>Hi</p>');
  expect(clean('<center><script>alert(1)</script><a><iframe src="x"></iframe><img src="x" onerror="alert(1)">ok</a></center>'))
    .toBe('<img>ok');
  for (const tag of ['script', 'iframe', 'object', 'noscript', 'noembed', 'textarea', 'template', 'xmp', 'button', 'select']) {
    expect(clean(`<${tag}>payload</${tag}>`)).toBe('');
  }
  expect(clean('<math><mi><a>x</a></mi></math>')).toBe('');
  expect(clean('<svg><a href="javascript:alert(1)"><text>x</text></a><foreignObject><p>y</p></foreignObject></svg>'))
    .toBe('<svg><text>x</text></svg>');
  expect(clean('<my-card>'.repeat(5000) + 'deep')).toBe('');
});

it('keeps table footers, abbreviations, keys and SVG link text without letting anything run', () => {
  const kept = '<table><tfoot><tr><td><abbr title="Kilobyte">KB</abbr> <kbd>Esc</kbd></td></tr></tfoot></table>';
  expect(sanitizeSlideHtml(kept)).toBe(kept);
  expect(sanitizeSlideHtml('<table><tfoot onclick="alert(1)"><tr><td><abbr onmouseover="alert(1)">a</abbr>'
    + '<kbd href="javascript:alert(1)">k</kbd><script>alert(1)</script></td></tr></tfoot></table>'))
    .toBe('<table><tfoot><tr><td><abbr>a</abbr><kbd>k</kbd></td></tr></tfoot></table>');
  expect(sanitizeSlideHtml('<svg><text><a href="javascript:alert(1)" onclick="alert(1)">y<tspan onload="alert(1)">z</tspan></a></text>'
    + '<a xlink:href="javascript:alert(1)"><script>alert(1)</script><style>*{}</style></a></svg>'))
    .toBe('<svg><text>y<tspan>z</tspan></text></svg>');
});

it('preserves passive quotation, contact and code markup and word breaks', () => {
  expect(sanitizeSlideHtml('<address>Studio<wbr>North</address><q cite="https://example.org">Quote</q><cite>Source</cite>'
    + '<samp>Output</samp><var>n</var>')).toBe('<address>Studio<wbr>North</address><q>Quote</q><cite>Source</cite><samp>Output</samp><var>n</var>');
});

describe('Editable PowerPoint text', () => {
  const deck = { id: 'deck', revision: 1, title: 'Deck', theme: 'paper' as const, canUndo: false,
    slides: [{ id: 'one', content: blankSlide('title') }] };
  async function exportDeck(separateText?: SlideCapture['separateText'], signal?: AbortSignal) {
    const load = vi.fn(async () => {});
    const report = vi.fn();
    const summaries: PptxSummary[] = [];
    const renderer = createSlideRenderer({ report, open: async () => ({ load, ...(separateText && { separateText }),
      captureScreenshot: async () => ({ bytes: new Uint8Array([1]), mime: 'image/png', width: 1920, height: 1080 }),
      print: async () => new Uint8Array(), close: async () => {} }) });
    const bytes = await renderer.render(deck, async () => '<p>Slide</p>', 'pptx', 0, signal,
      { onPptxSummary: (summary) => summaries.push(summary) });
    const xml = await (await JSZip.loadAsync(bytes)).file('ppt/slides/slide1.xml')!.async('string');
    return { xml, load, report, summaries };
  }
  const pictures = (xml: string) => xml.match(/<p:pic>/gu)?.length;

  it('adds native text over the slide picture', async () => {
    const { xml, summaries } = await exportDeck(async () => titleBox);
    expect(xml).toContain('<a:t>Quarterly review</a:t>');
    expect(xml).toContain('<a:off x="914400" y="457200"/>');
    expect(xml).toContain('<a:srgbClr val="1C1F1D"/>');
    expect(xml).toContain('typeface="DM Sans"');
    expect(pictures(xml)).toBe(1);
    expect(summaries).toEqual([{ editableSlides: 1, pictureSlides: 0 }]);
  });

  it('writes the paragraph settings once, before the first run', async () => {
    const [box] = titleBox.boxes;
    const [run] = box!.runs;
    const { xml } = await exportDeck(async () => ({ pictureText: false, boxes: [{ ...box!, runs: [
      { ...run!, text: 'Plain\nand ' }, { ...run!, text: 'slanted', italic: true }] }] }));
    const paragraph = xml.match(/<a:p>.*?<\/a:p>/su)![0];
    expect(paragraph.match(/<a:pPr\b/gu)).toHaveLength(1);
    expect(paragraph).toMatch(/^<a:p><a:pPr\b[^>]*algn="l"/u);
    expect([...paragraph.matchAll(/<a:t>(.*?)<\/a:t>|(<a:br\/>)/gu)].map(([, text, br]) => text ?? br)).toEqual(['Plain', '<a:br/>', 'and ', 'slanted']);
  });

  it.each([
    ['ui-monospace, SFMono-Regular, Menlo, monospace', 'Courier New'],
    ["ui-serif, 'New York', Georgia, serif", 'Times New Roman'],
    ["ui-sans-serif, system-ui, 'Segoe UI', sans-serif", 'Arial'],
    ["'Space Grotesk', ui-sans-serif, sans-serif", 'Space Grotesk'],
  ])('writes the font stack %s as %s', async (font, face) => {
    const [box] = titleBox.boxes;
    const { xml } = await exportDeck(async () => ({ pictureText: false, boxes: [{ ...box!, runs: [{ ...box!.runs[0]!, font }] }] }));
    expect(xml).toContain(`<a:latin typeface="${face}"`);
  });

  it('drops control characters that XML does not allow', async () => {
    const [box] = titleBox.boxes;
    const { xml } = await exportDeck(async () => ({ pictureText: false, boxes: [{ ...box!, runs: [{ ...box!.runs[0]!, text: 'One\u000BTwo\tThree' }] }] }));
    expect(xml).toContain('<a:t>One Two\tThree</a:t>');
  });

  it('keeps the exact width of justified text', async () => {
    const { xml } = await exportDeck(async () => ({ pictureText: false, boxes: [{ ...titleBox.boxes[0]!, align: 'justify' }] }));
    expect(xml).toContain('<a:ext cx="4572000" cy="571500"/>');
  });

  it('keeps a picture-only export for a host that cannot separate text', async () => {
    const { xml, load, summaries } = await exportDeck();
    expect(xml).not.toContain('<a:t>Quarterly review</a:t>');
    expect(pictures(xml)).toBe(1);
    expect(load).toHaveBeenCalledTimes(1);
    expect(summaries).toEqual([{ editableSlides: 0, pictureSlides: 1 }]);
  });

  it('counts a slide without any text in neither number', async () => {
    const { summaries } = await exportDeck(async () => ({ boxes: [], pictureText: false }));
    expect(summaries).toEqual([{ editableSlides: 0, pictureSlides: 0 }]);
  });

  it('reloads and exports a picture when reading the text fails', async () => {
    const error = new Error('script failed');
    const { xml, load, report, summaries } = await exportDeck(async () => { throw error; });
    expect(pictures(xml)).toBe(1);
    expect(load).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenCalledWith({ operation: 'deck.pptx-text', error });
    expect(summaries).toEqual([{ editableSlides: 0, pictureSlides: 1 }]);
  });

  it('still cancels while text is being read', async () => {
    const controller = new AbortController();
    const failing = async (): Promise<SlideText> => { controller.abort(); throw new Error('page closed'); };
    await expect(exportDeck(failing, controller.signal)).rejects.toMatchObject({ code: 'cancelled' });
  });

});

describe('Editable PowerPoint export tool', () => {
  it('returns the slide counts with an exported HTML deck', async () => {
    using db = new DatabaseSync(':memory:');
    const store = openSlideDecks({ db, changed: () => {} });
    const saved = store.create({ title: 'Html', slides: [{ ...blankSlide('html'), layout: 'html', html: '<p>Hi</p>',
      section: '', footnote: '', chrome: false }] });
    const registrations = new Map<string, (input: unknown) => unknown>();
    const renderer = { capture: async () => '', render: async (...args: unknown[]) => {
      (args[5] as { onPptxSummary(summary: PptxSummary): void }).onPptxSummary({ editableSlides: 1, pictureSlides: 0 });
      return new Uint8Array();
    } };
    registerDeckCommands({
      registry: { register: (tool) => registrations.set(tool.id, (input) => tool.apply(tool.input.parse(input), { actor: 'agent' })) },
      store, documents: async () => '', renderer,
      assets: { chart: async () => ({ series: 'Value', points: [] }), image: async () => new Uint8Array() },
      exportFile: async () => ({ libraryId: saved.id, name: 'Html.pptx', reference: 'output', path: 'Html.pptx' }),
      navigate: () => {}, setWorkspace: () => {},
    });
    await expect(registrations.get('deck.export')!({ id: saved.id, format: 'pptx' }))
      .resolves.toMatchObject({ editableSlides: 1, pictureSlides: 0 });
  });
});

it('draws bar, line and pie chart slides and keeps horizontal bars without a type', async () => {
  const documents = createSlideDocuments({ compileCss: async () => '', assets: {
    chart: async () => ({ series: 'Revenue', points: [{ label: 'North', value: 3 }, { label: 'South', value: 1 }] }),
    image: async () => new Uint8Array() } });
  const source = { reference: 'LIB:00000000-0000-4000-8000-000000000001' as const, worksheet: '', range: 'A1:B3', headers: true };
  const render = (chartType?: 'bar' | 'line' | 'pie') => documents({ id: 'deck', revision: 1, title: 'Deck', theme: 'paper', canUndo: false,
    slides: [{ id: 'slide', content: { layout: 'chart', title: 'Sales', notes: '', source, chartType } }] }, 0);

  expect(await render()).toContain('style="left:0%;width:100%"');
  expect(await render('bar')).toContain('<rect class="fill-accent" x="100" y="10" width="300" height="280">');
  expect(await render('line')).toContain('<polyline class="stroke-accent"');
  expect(await render('pie')).toContain('A1 1 0 1 1');
});

// linkedom has no layout or styles, so both are stubbed: data-style and data-rect describe each element.
async function readText(body: string) {
  const { document } = parseHTML(`<html><head></head><body><div class="jini-office-slide">${body}</div></body></html>`);
  const rectOf = (element: Element) => {
    const [left = 0, top = 0, width = 960, height = 540] = element.getAttribute('data-rect')?.split(' ').map(Number) ?? [];
    return { left, top, width, height, right: left + width, bottom: top + height };
  };
  for (const element of [document.body, ...document.querySelectorAll('*')]) {
    Object.assign(element, { getBoundingClientRect: () => rectOf(element as unknown as Element) });
  }
  Object.assign(document, {
    elementFromPoint: () => document.querySelector('.jini-office-slide'),
    createRange: () => {
      let parent: Element;
      return { selectNodeContents: (node: Node) => { parent = node.parentNode as Element; },
        getClientRects: () => [rectOf(parent)] };
    },
  });
  const computed = (element: Element, pseudo?: string) => pseudo ? { content: 'none' } : {
    display: /^(span|b|u|br)$/u.test(element.localName) ? 'inline' : 'block',
    fontFamily: 'Arial', fontSize: '20px', fontWeight: element.localName === 'b' ? '700' : '400', color: 'rgb(16, 32, 48)',
    whiteSpace: 'normal', textAlign: 'start', textTransform: 'none',
    textDecorationLine: element.localName === 'u' ? 'underline' : 'none',
    ...Object.fromEntries(element.getAttribute('data-style')?.split(';').map((rule) => rule.split(':')) ?? []),
  };
  const run = new Function('document', 'getComputedStyle', 'requestAnimationFrame', `return ${slideTextScript}`);
  const result = readSlideText(await run(document, computed, (done: () => void) => done()));
  return { ...result, html: document.body.innerHTML };
}

describe('Slide text script', () => {
  it('returns one box per block with a run per style and hides only that text', async () => {
    const { boxes, pictureText, html } = await readText(
      '<p data-rect="10 20 300 24">Hello   <b data-rect="70 20 50 24">bold</b> <u data-rect="130 20 60 24">line</u><br>  <span data-rect="10 44 40 24">next</span> </p>');
    expect(pictureText).toBe(false);
    expect(boxes).toHaveLength(1);
    expect(boxes[0]!.runs.map(({ text, bold, underline }) => [text, bold, underline])).toEqual(
      [['Hello ', false, false], ['bold', true, false], [' ', false, false], ['line', false, true], ['\nnext', false, false]]);
    expect(boxes[0]!.runs[0]!.color).toBe('102030');
    expect(html).toContain('<jini-hide');
    expect(html).toContain('text-decoration-color');
    expect(html).toMatch(/transition:\s*none/u);
  });

  it('sizes a line by its largest text, whichever comes first', async () => {
    const { boxes } = await readText('<p data-style="lineHeight:24px"><span data-rect="0 60 20 26" data-style="lineHeight:28px">$</span>' +
      '<b data-rect="20 20 80 78" data-style="lineHeight:60px">42</b></p>');
    expect(boxes[0]).toMatchObject({ y: 29, h: 60, lineHeight: 60, wrap: false });
  });

  it.each([[true, ' '], [false, '<br>']])('sets wrap to %s for two lines joined by "%s"', async (wrap, join) => {
    const { boxes } = await readText(`<p><span data-rect="0 0 90 20">One</span>${join}<span data-rect="0 20 90 20">two</span></p>`);
    expect(boxes[0]!.wrap).toBe(wrap);
  });

  it('keeps text that was only moved, such as a centred box, editable', async () => {
    const { boxes } = await readText('<p data-style="transform:matrix(1, 0, 0, 1, -50, 0)">Moved</p>');
    expect(boxes[0]!.runs[0]!.text).toBe('Moved');
  });

  it.each([
    ['drawing text', '<svg><text>Axis</text></svg>'],
    ['turned text', '<p data-style="transform:matrix(0, 1, -1, 0, 0, 0)">Turned</p>'],
    ['lines pushed aside by a float', '<p data-rect="80 0 200 20">Beside<br><b data-rect="10 24 200 20">below</b></p>'],
    ['faded ancestors', '<div data-style="opacity:0.5"><p>Faded</p></div>'],
    ['gradient text', '<p data-style="backgroundClip:text">Shiny</p>'],
    ['a superscript', '<p>x<span data-style="verticalAlign:super">2</span></p>'],
    ['a superscript raised by an offset', '<p>x<span data-style="position:relative;top:-9px"><b>2</b></span></p>'],
    ['lines of different heights', '<p><b data-rect="0 0 90 60">Big</b><br><span data-rect="0 60 90 20">small</span><br><span data-rect="0 80 90 20">small</span></p>'],
    ['a highlighted phrase', '<p>Some <span data-style="backgroundColor:rgb(255, 240, 0)">marked</span> words</p>'],
    ['a wide gap between words', '<p>Some <span data-style="marginLeft:64px">spaced</span> words</p>'],
    ['a coloured underline', '<p>Some <u data-style="textDecorationColor:rgb(255, 0, 0)">lined</u> words</p>'],
    ['a shadow', '<p data-style="textShadow:1px 1px black">Shadow</p>'],
    ['a box inside a sentence', '<p>Before <span data-style="display:inline-block">badge</span> after</p>'],
    ['clipped text', '<div data-rect="0 0 50 20" data-style="overflowX:hidden"><p data-rect="0 0 200 20">Truncated</p></div>'],
  ])('leaves %s in the picture', async (_name, body) => {
    const { boxes, pictureText, html } = await readText(body);
    expect(boxes).toEqual([]);
    expect(pictureText).toBe(true);
    expect(html).not.toContain('<jini-hide');
  });
});

it('exports the error its store throws from the slides entry', () => {
  const store = createDeckStore({ storage: createMemoryDeckPersistence(), newId: randomUUID, changed: () => {}, sanitizer: { sanitizeSlide, sanitizeStyle } });
  expect(() => store.get({ id: 'missing' })).toThrow(OfficeError);
});

describe('Optional slide limits', () => {
  it('names the limit and the actual slide count, and still allows other edits', () => {
    const storage = createMemoryDeckPersistence();
    const ports = { storage, changed: () => {}, newId: randomUUID, sanitizer: { sanitizeSlide, sanitizeStyle } };
    const open = createDeckStore(ports);
    const deck = open.create({ title: 'Long', slides: [blankSlide('title'), blankSlide('bullets'), blankSlide('image')] });
    const limited = createDeckStore({ ...ports, maxSlides: 2 });
    const message = 'A deck can have at most 2 slides. This change would make 4.';
    expect(() => limited.edit({ type: 'duplicate_slide', id: deck.id, revision: 1, slideId: deck.slides[0]!.id })).toThrow(message);
    expect(() => limited.create({ title: 'New', slides: [1, 2, 3].map(() => blankSlide('title')) }))
      .toThrow('A deck can have at most 2 slides. This change would make 3.');
    expect(limited.edit({ type: 'rename', id: deck.id, revision: 1, title: 'Renamed' }).revision).toBe(2);
  });

  it('reports a stalled screenshot with its slide number and starts cleanup once', async () => {
    const stalled = new Promise<never>(() => {});
    const close = vi.fn(() => stalled);
    const renderer = createSlideRenderer({ timeoutMs: 20, open: async () => ({
      load: async () => {},
      captureScreenshot: () => stalled,
      print: async () => new Uint8Array(),
      close,
    }) });
    const deck = { id: 'deck', revision: 1, title: 'Deck', theme: 'paper' as const, canUndo: false,
      slides: [{ id: 'one', content: blankSlide('title') }] };

    await expect(renderer.render(deck, async () => '<p>Slide</p>', 'png', 0))
      .rejects.toThrow('Slide capture step "screenshot" on slide 1 timed out after 20 ms.');
    expect(close).toHaveBeenCalledOnce();
  });

  it('refuses an export larger than the host allows', async () => {
    const renderer = createSlideRenderer({ maxExportBytes: 2, open: async () => ({ load: async () => {},
      captureScreenshot: async () => ({ bytes: new Uint8Array([1, 2, 3]), mime: 'image/png', width: 1920, height: 1080 }),
      print: async () => new Uint8Array(), close: async () => {} }) });
    const deck = { id: 'deck', revision: 1, title: 'Deck', theme: 'paper' as const, canUndo: false,
      slides: [{ id: 'one', content: blankSlide('title') }] };
    await expect(renderer.render(deck, async () => '<p>Slide</p>', 'png', 0))
      .rejects.toThrow('The PNG export is 3 bytes. The limit is 2 bytes.');
  });
});
