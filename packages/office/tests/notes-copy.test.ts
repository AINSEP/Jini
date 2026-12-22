import { expect, it } from 'vitest';
import { notesEs, notesI18n } from '../src/notes.js';

const holes = (text: string) => (text.match(/\{\w+\}/gu) ?? []).sort();

it('gives every notes language the same keys and placeholders', () => {
  expect(Object.keys(notesI18n)).toHaveLength(21);
  for (const [locale, texts] of Object.entries(notesI18n)) {
    expect(Object.keys(texts).sort(), locale).toEqual(Object.keys(notesEs).sort());
    for (const [key, text] of Object.entries(texts)) expect(holes(text), `${locale}: ${key}`).toEqual(holes(key));
  }
});
