import { unzipSync } from 'fflate';
import { expect, it } from 'vitest';
import { themeTokens } from '../contract.js';
import { readThemeUpload, zipTheme } from '../files.js';
import { checkThemePackage, effectiveTokens } from '../package.js';
import { templatePackage } from '../template.js';
import { classicTheme } from '../themes/index.js';
import { css } from './fixtures.js';

const brand = { name: '--brand-glow', group: 'Accent' as const, required: true, description: 'Glow */ <around> the logo.' };
const tokenContract = [...themeTokens, brand];

it('checks packages against the host\'s token contract, and against the default without one', () => {
  const input = { manifest: { name: 'Own' }, css, files: {} };
  expect(checkThemePackage(input).ok).toBe(true);
  expect(checkThemePackage(input, { tokenContract })).toMatchObject({ ok: false, error: expect.stringContaining('--brand-glow') });
  expect(checkThemePackage({ ...input, css: ':root { --bg: #000000; } :root[data-color-scheme="dark"] { --bg: #000000; }' },
    { tokenContract: [] }).ok).toBe(true);
});

it('writes a template that imports again with the same values', () => {
  const template = templatePackage([classicTheme.css], { name: 'Starter' });
  expect(checkThemePackage({ ...template, files: {} }).ok).toBe(true);
  expect(template.manifest.name).toBe('Starter');
  for (const scheme of ['light', 'dark'] as const) {
    expect(effectiveTokens([template.css], scheme)).toEqual(effectiveTokens([classicTheme.css], scheme));
  }
  expect(template.css).toContain('/* Required. Page canvas behind everything. */');
});

it('leaves a token the theme lacks for the author to fill in', () => {
  const template = templatePackage([classicTheme.css], { tokenContract });
  expect(template.css).toContain('/* --brand-glow: ; Required. Glow * / around> the logo. */');
  expect(checkThemePackage({ ...template, files: {} }).ok).toBe(true);
  expect(checkThemePackage({ ...template, files: {} }, { tokenContract }).ok).toBe(false);
});

it('zips a theme that reads back as an upload', async () => {
  const { name, bytes } = zipTheme({ ...templatePackage([classicTheme.css], { name: 'My Theme!' }), fonts: {} });
  expect(name).toBe('my-theme.zip');
  expect(Object.keys(unzipSync(bytes)).sort()).toEqual(['manifest.json', 'theme.css']);
  const read = await readThemeUpload([new File([new Uint8Array(bytes)], name)]);
  expect(read.ok).toBe(true);
});

it('publishes the same builder under the theme-specific name', async () => {
  const api = await import('../index.js');
  expect(api.templateThemePackage).toBe(templatePackage);
});
