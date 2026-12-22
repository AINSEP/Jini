import BetterSqlite3 from 'better-sqlite3';
import { createChatDeckSpec } from '../src/slides/react/chat-deck.js';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { blankSlide, createDeckStore, createDeckPort, createMemoryDeckPersistence, pointsFrom, slidesHash, deckIdFromHash, presentationFromHash } from '../src/slides.js';
import { deckChannels, chatDeckComponentId } from '../src/slides/compatibility.js';
import { createSlideDocuments, compileSlideCss, sanitizeSlide, sanitizeStyle } from '../src/slides/html.js';
import { registerDeckCommands, registerSlideReview, type SlideToolRegistry } from '../src/slides/tools.js';
import { ensureSchema, openSlideDecks, openSlideMarkups, slidesMigrations, type SlidesSqlitePort } from '../src/slides/sqlite.js';

describe('Slides compatibility', () => {
  it('reopens legacy rows and commits each edit and history entry once', () => {
    using db = new DatabaseSync(':memory:');
    let changes = 0;
    const store = openSlideDecks({ db, changed: () => changes++ });
    const deck = store.create({ title: 'Original', slides: [blankSlide('title'), blankSlide('bullets')] });
    const [first, second] = deck.slides;
    expect(deck.slug).toBeUndefined();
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
      'save_markup', 'set_style', 'undo', 'update_slide',
    ].map((name) => `deck.${name}`));
    expect(registrations.get('deck.open')?.({ deckId: deck.id })).toEqual({
      id: deck.id, title: deck.title, theme: deck.theme, revision: 1, canUndo: false, designed: false,
      slides: [{ id: deck.slides[0]!.id, title: deck.title, layout: 'title' }], route: slidesHash(deck.id),
    });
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
