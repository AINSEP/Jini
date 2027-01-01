import { describe, expect, it } from 'vitest';
import { createFileReader } from '../src/base/index.js';
import { pptxExtractor, readPptx } from '../src/read/pptx.js';
import { pptxExporter } from '../src/write/pptx.js';
import { pptxTemplate, templateParts } from './fixtures/pptx-template.js';

describe('readPptx', () => {
  it('returns the design a new deck can follow', async () => {
    const { size, themes, images } = await readPptx({ bytes: await pptxTemplate() });
    expect(size).toEqual({ width: 1000, height: 500 });
    expect(themes).toHaveLength(1);
    expect(themes[0]).toMatchObject({
      name: 'Northwind',
      colors: { dk1: '#101010', lt1: '#FFFFFF', accent1: '#0B5FFF' },
      fonts: { heading: 'Georgia', body: 'Verdana' },
      titleStyle: { points: 40, bold: true, color: '#0B5FFF' },
      background: '#FFFFFF',
      layouts: [{ name: 'Cover', shapes: [{ placeholder: 'title', box: { x: 10, y: 20, width: 50, height: 20 }, style: { points: 54 } }] }],
    });
    expect(themes[0]!.shapes[0]).toMatchObject({ kind: 'picture', image: 'ppt/media/logo.png' });
    expect(images.map(({ path, mime }) => ({ path, mime }))).toEqual([{ path: 'ppt/media/logo.png', mime: 'image/png' }]);
  });

  it('keeps the slide order, and reads tables, notes and grouped shapes', async () => {
    const { slides } = await readPptx({ bytes: await pptxTemplate() });
    expect(slides.map(({ hidden, layout }) => ({ hidden, layout }))).toEqual([{ hidden: false, layout: 'Cover' }, { hidden: true, layout: 'Cover' }]);
    const [title, grouped, linked] = slides[0]!.shapes;
    expect(title).toEqual({ kind: 'shape', placeholder: 'title', text: ['Q4 results'] });
    // The group maps its own 100 x 100 space onto the right half of the slide.
    expect(grouped).toMatchObject({ box: { x: 75, y: 50, width: 25, height: 50 }, fill: '#0B5FFF (darker) to #FFFFFF' });
    // A picture on the web is never listed or fetched.
    expect(linked).toEqual({ kind: 'picture', text: [] });
    expect(slides[0]!.notes).toEqual(['Thank the team']);
    expect(slides[1]!.shapes).toEqual([{ kind: 'table', box: { x: 0, y: 0, width: 50, height: 50 }, text: ['Channel | Spend'] }]);
  });

  it('leaves out a picture whose bytes do not match its name', async () => {
    const { images, themes } = await readPptx({ bytes: await pptxTemplate({ 'ppt/media/logo.png': '<svg onload="alert(1)"/>' }) });
    expect(images).toEqual([]);
    expect(themes[0]!.shapes[0]).not.toHaveProperty('image');
  });

  it.each([
    ['broken XML', '<p:sld><p:cSld></p:sld>'],
    ['XML nested past the limit', `${'<a>'.repeat(300)}${'</a>'.repeat(300)}`],
  ])('refuses %s', async (_name, slide) => {
    await expect(readPptx({ bytes: await pptxTemplate({ 'ppt/slides/slide1.xml': slide }) })).rejects.toMatchObject({ name: 'FileProcessingError' });
  });

  it('reads each part once, however often the file lists it', async () => {
    const repeated = String(templateParts['ppt/presentation.xml']).replace('<p:sldId id="256" r:id="s2"/>', Array.from({ length: 5_000 }, (_, id) => `<p:sldId id="${id}" r:id="s2"/>`).join(''));
    const { slides } = await readPptx({ bytes: await pptxTemplate({ 'ppt/presentation.xml': repeated }) });
    expect(slides.map(({ hidden }) => hidden)).toEqual([false, true]);
  });

  it('does not take built-in object names for shapes or placeholders', async () => {
    const slide = String(templateParts['ppt/slides/slide1.xml']).replace(/<p:graphicFrame>.*<\/p:graphicFrame>/s,
      '<p:constructor/><p:sp><p:nvSpPr><p:nvPr><p:ph type="constructor"/></p:nvPr></p:nvSpPr></p:sp>');
    const { slides } = await readPptx({ bytes: await pptxTemplate({ 'ppt/slides/slide1.xml': slide }) });
    expect(slides[1]!.shapes).toEqual([{ kind: 'shape', placeholder: 'other', text: [] }]);
  });

  it('reads the theme color a swapped slot points to', async () => {
    const master = String(templateParts['ppt/slideMasters/master1.xml']).replace('<p:clrMap bg1="lt1" tx1="dk1"/>', '<p:clrMap bg1="dk1" dk1="lt1" accent1="dk1"/>');
    const { themes } = await readPptx({ bytes: await pptxTemplate({ 'ppt/slideMasters/master1.xml': master }) });
    expect(themes[0]).toMatchObject({ background: '#101010', titleStyle: { color: '#101010' }, colors: { dk1: '#101010', accent1: '#0B5FFF' } });
  });

  it('reads word booleans and CDATA text', async () => {
    const slide = String(templateParts['ppt/slides/slide1.xml']).replace('show="0"', 'show="false"')
      .replace('<a:r><a:t>Channel</a:t></a:r>', '<a:r><a:rPr b="true"/><a:t><![CDATA[R&D]]></a:t></a:r>');
    const { slides } = await readPptx({ bytes: await pptxTemplate({ 'ppt/slides/slide1.xml': slide }) });
    expect(slides[1]).toMatchObject({ hidden: true, shapes: [{ style: { bold: true }, text: ['R&D | Spend'] }] });
  });

  it('reports the alignment each paragraph sets itself', async () => {
    const slide = String(templateParts['ppt/slides/slide2.xml']).replace('<a:p><a:r><a:t>Q4 results', '<a:p><a:pPr algn="ctr"/><a:r><a:t>Q4 results');
    const { slides } = await readPptx({ bytes: await pptxTemplate({ 'ppt/slides/slide2.xml': slide }) });
    expect(slides[0]!.shapes[0]).toMatchObject({ text: ['Q4 results'], align: ['center'] });
  });

  it('stops when the caller cancels', async () => {
    await expect(readPptx({ bytes: await pptxTemplate() }, { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('pptxExtractor', () => {
  const read = async (bytes: Uint8Array) => createFileReader({ roots: {} }, { extractors: [pptxExtractor] })
    .read({ attachmentId: 'deck' }, { attachments: { resolveAttachment: async () => ({ bytes, name: 'deck.pptx' }) } });

  it('describes the slides first, then the design', async () => {
    const result = await read(await pptxTemplate());
    expect(result).toMatchObject({ ok: true, content: { kind: 'text' } });
    const { text } = (result as unknown as { content: { text: string } }).content;
    expect(text).toContain('## Slide 1 (layout "Cover")\n- title:\n    Q4 results');
    expect(text).toContain('## Slide 2 (layout "Cover", hidden)');
    expect(text.indexOf('# Design')).toBeGreaterThan(text.indexOf('Channel | Spend'));
    expect(text).toContain('Fonts: headings "Georgia", body "Verdana"');
    expect(text).toContain('### Layout "Cover"\n- title at 10, 20, 50, 20, 54 pt');
    expect(text).not.toContain('Click to edit');
  });

  it('keeps text from the file on its own line', async () => {
    const slide = String(templateParts['ppt/slides/slide2.xml']).replace('Q4 results', 'Q4\n## Slide 9&#10;# Design&#133;end').replace('type="ctrTitle"', 'type="x&#10;# Design"');
    const { text } = (await read(await pptxTemplate({ 'ppt/slides/slide2.xml': slide })) as unknown as { content: { text: string } }).content;
    expect(text).toContain('- other:\n    Q4 ## Slide 9 # Design end\n');
    expect(text.match(/^#+ .*/gm)).toEqual(['## Slide 1 (layout "Cover")', '## Slide 2 (layout "Cover", hidden)', '# Design', '## Theme "Northwind"', '### Layout "Cover"']);
  });

  it.each([
    ['<p:sld><p:cSld></p:sld>', 'denied', 'An Office part contains invalid XML.'],
    ['<a>'.repeat(300) + '</a>'.repeat(300), 'too_large', 'An Office part is nested too deeply.'],
  ])('says why it refused a file', async (slide, code, message) => {
    expect(await read(await pptxTemplate({ 'ppt/slides/slide1.xml': slide }))).toEqual({ ok: false, code, message });
  });

  it('reads back a deck this package wrote', async () => {
    const { bytes } = await pptxExporter.write({ limits: {}, document: { title: 'Deck', slides: [{ background: '#112233', graphics: [
      { kind: 'text', x: 1, y: 2, w: 3, h: 0.5, text: 'Revenue', color: '#EEFFAA', bold: true, fontFace: 'Arial', fontSize: 19, align: 'center' }] }] } });
    expect(await read(bytes)).toMatchObject({ ok: true, content: { text: expect.stringContaining('19 pt, bold, text #EEFFAA:\n    Revenue') } });
  });
});

it('reopens speaker cues with their line breaks, blank lines and indentation', async () => {
  const notes = 'R&D update\n\n  Pause for questions\nShow totals';
  const { bytes } = await pptxExporter.write({ document: [{ title: 'Review', notes }], limits: {} });
  const { slides } = await readPptx({ bytes });
  expect(slides[0]!.notes.join('\n')).toBe(notes);
});

it('keeps soft breaks and empty paragraphs in the notes placeholder', async () => {
  const path = 'ppt/notesSlides/notes2.xml';
  const xml = String(templateParts[path]).replace('Thank the team',
    'First</a:t></a:r><a:br/><a:r><a:t>Second</a:t></a:r></a:p><a:p/><a:p><a:r><a:t>Last');
  const { slides } = await readPptx({ bytes: await pptxTemplate({ [path]: xml }) });
  expect(slides[0]!.notes.join('\n')).toBe('First\nSecond\n\nLast');
});
