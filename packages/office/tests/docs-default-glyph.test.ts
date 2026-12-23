import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { DefaultGlyph } from '../src/docs/editor/default-glyph.js';

const draw = (name: string) => renderToStaticMarkup(createElement(DefaultGlyph, { name }));

it('draws an icon for a toolbar name and never prints the name', () => {
  expect(draw('search-line')).toContain('<path d="M10.5 4');
  for (const name of ['search-line', 'no-such-line', 'constructor']) expect(draw(name).replace(/<[^>]*>/gu, '')).toBe('');
});
