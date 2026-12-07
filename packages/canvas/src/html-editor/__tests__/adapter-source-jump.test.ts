// @vitest-environment node
import { expect, it } from 'vitest';
import { findEditorBlockOpening } from '../../adapters/grapesjs/source-tools.js';

it('returns the exact authored opening tag as well as the source selection', () => {
  const openingTag = "<section\n id='hero'>";
  const html = `<section>Earlier</section>${openingTag}Headline</section>`;
  const range = findEditorBlockOpening({ html, target: { tagName: 'section', id: 'hero', occurrenceIndex: 0 } });
  expect(range).toEqual({ start: html.indexOf(openingTag), end: html.indexOf(openingTag) + openingTag.length, openingTag });
});
