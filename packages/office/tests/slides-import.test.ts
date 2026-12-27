import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { convertPresentation, createDeckStore, createMemoryDeckPersistence, importPresentation, type PresentationSource } from '../src/slides.js';
import { sanitizeSlide, sanitizeStyle } from '../src/slides/static-html.js';

const fixture = (): PresentationSource => ({
  size: { width: 960, height: 540 },
  themes: [{
    fonts: { heading: 'Georgia', body: 'Serif;{}' },
    background: '#112233 to #445566',
    shapes: [{ kind: 'picture', image: 'logo', text: [], box: { x: 0, y: 0, width: 10, height: 10 } },
      { kind: 'shape', placeholder: 'text', style: { bold: true, points: 12 }, text: [] }],
    layouts: [{ key: 'layout', shapes: [
      { kind: 'shape', placeholder: 'content', box: { x: 10, y: 20, width: 80, height: 40 }, style: { points: 24 }, text: [] },
      { kind: 'shape', placeholder: 'content', box: { x: 20, y: 60, width: 80, height: 40 }, text: [] },
    ] }],
  }],
  slides: [{
    layoutKey: 'layout', notes: ['Notes'],
    shapes: [
      { kind: 'shape', placeholder: 'title', text: ['<Deck>'] },
      { kind: 'shape', placeholder: 'content', text: ['R&D'], style: { color: '#abcdef' } },
      { kind: 'shape', placeholder: 'text', text: ['Second'] },
      { kind: 'chart', text: [] }, { kind: 'graphic', text: [] }, { kind: 'picture', image: 'missing', text: [] },
    ],
  }],
  images: [{ path: 'logo', mime: 'image/png', bytes: Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10) }],
});

it('converts editable text, inherits nth placeholders, layers pictures and counts omissions', () => {
  const { slides, omitted, pictures } = convertPresentation(fixture());
  expect(omitted).toEqual({ charts: 1, drawings: 1, pictures: 1 });
  expect(pictures.map(({ path }) => path)).toEqual(['logo']);
  expect(slides[0]).toMatchObject({ title: '<Deck>', notes: 'Notes', layout: 'html', chrome: false });
  const html = (slides[0] as Extract<typeof slides[number], { layout: 'html' }>).html;
  expect(html).toContain('linear-gradient(90deg,#112233,#445566)');
  expect(html).toContain('left:10%;top:20%;width:80%;height:40%;overflow:hidden;z-index:3;color:#abcdef;font-size:24px;font-weight:bold;font-family:Serif');
  expect(html).toContain('left:20%;top:60%');
  expect(html).toContain('&#60;Deck&#62;');
  expect(html).toContain('R&#38;D');
  expect(html.indexOf('<img')).toBeLessThan(html.indexOf('R&#38;D'));
});

it('rejects oversized and over-count decks before saving pictures and persists a valid import', async () => {
  const source = fixture();
  const store = createDeckStore({ storage: createMemoryDeckPersistence(), newId: randomUUID, changed: vi.fn(), maxSlides: 1,
    sanitizer: { sanitizeSlide, sanitizeStyle } });
  const slide = source.slides[0]!;
  const savePictures = vi.fn(async () => ['LIB:' + randomUUID()]);
  const read = vi.fn().mockResolvedValueOnce({ ...source, slides: [slide, slide] })
    .mockResolvedValueOnce({ ...source, slides: [{ ...slide, shapes: [{ kind: 'shape', text: ['x'.repeat(100_000)] }] }] })
    .mockResolvedValueOnce(source);
  const input = { name: 'Quarterly.potx', bytes: new Uint8Array(), store, context: {}, port: { open: vi.fn(), read, savePictures } };
  await expect(importPresentation(input)).rejects.toMatchObject({ code: 'invalid-data' });
  await expect(importPresentation(input)).rejects.toMatchObject({ code: 'invalid-data' });
  expect(savePictures).not.toHaveBeenCalled();
  const imported = await importPresentation(input);
  expect(savePictures).toHaveBeenCalledOnce();
  expect(store.get({ id: imported.id })).toMatchObject({ title: 'Quarterly', slides: [{ content: { layout: 'html', title: '<Deck>' } }] });
});

it('counts slides hidden in the file, which the deck shows', () => {
  const source = fixture();
  const slide = source.slides[0]!;
  const { slides, omitted } = convertPresentation({ ...source, slides: [slide, { ...slide, hidden: true }] });
  expect(slides).toHaveLength(2);
  expect(omitted.hiddenSlides).toBe(1);
});

it('counts tables that become plain paragraphs', () => {
  const source = fixture();
  const slide = source.slides[0]!;
  const { omitted } = convertPresentation({ ...source, slides: [{ ...slide, shapes: [{ kind: 'table', text: ['Cell'] }] }] });
  expect(omitted.tables).toBe(1);
});

it('names a damaged or foreign file in plain words, not the archive reader words', async () => {
  const store = createDeckStore({ storage: createMemoryDeckPersistence(), newId: randomUUID, changed: vi.fn(),
    sanitizer: { sanitizeSlide, sanitizeStyle } });
  const read = vi.fn().mockRejectedValue(new Error('The Office ZIP end of central directory is incomplete.'));
  await expect(importPresentation({ name: 'Cut.pptx', bytes: new Uint8Array(), store, context: {},
    port: { open: vi.fn(), read, savePictures: vi.fn() } })).rejects.toMatchObject({
    code: 'bad-format', message: 'This is not a PowerPoint file, or the file is damaged.' });
});

it('gives unsized text a 24px base and inherits the body font outside placeholders', () => {
  const source = fixture();
  const slide = { ...source.slides[0]!, shapes: [
    { kind: 'shape' as const, placeholder: 'title', text: ['  '] },
    { kind: 'shape' as const, text: ['Quarterly milestones'] },
  ] };
  const { slides } = convertPresentation({ ...source, slides: [slide, { ...slide, shapes: [] }] });
  expect(slides.map(({ title }) => title)).toEqual(['Quarterly milestones', 'Slide 2']);
  expect(slides[0]).toMatchObject({ html: expect.stringContaining('font-size:24px;font-family:Serif') });
  expect(slides[0]).toMatchObject({ html: expect.stringContaining('>Quarterly milestones</p>') });
});
