import { isThemeFont, isThemeFontPath, isWoff2, maxPackageTotalFontBytes } from '../index.js';
import { describe, expect, it } from 'vitest';
import { checkThemePackage, composeThemeCss, effectiveTokens, exportPackage, maxThemeCssBytes, resolveToken, splitThemeCss, toBase64, validateThemeCss } from '../index.js';
import { css, fontBytes, fontPath, themeOptions } from './fixtures.js';

it('round trips binary data across the Base64 encoder chunk boundary', () => {
  const bytes = Uint8Array.from({ length: 0x8000 + 1 }, (_, index) => (index + 255) % 256);
  const expected = Buffer.from(bytes);
  const encoded = toBase64(bytes);
  expect(encoded).toBe(expected.toString('base64'));
  expect(Buffer.from(encoded, 'base64')).toEqual(expected);
});

it('encodes empty bytes as an empty Base64 string', () => {
  expect(toBase64(new Uint8Array())).toBe('');
});

describe('theme CSS', () => {
  it.each([
    ['', 'Paste or upload'],
    ['body { --fg: red; }', 'only set custom properties'],
    [':root { color: red; }', 'only set custom properties'],
    [':root { --jini-bg: red; }', 'reserved'],
    [':root { --JINI-bg: red; }', 'reserved'],
    [':root { --fg: red !important; }', '!important'],
    [':root { --fg: url(https://example.invalid); }', 'resource functions'],
    [':root { --fg: src("a"); }', 'resource functions'],
    [':root { --fg: var(--a)); }', 'only set custom properties'],
    ['<style>:root { --fg: red; }</style>', 'only set custom properties'],
    [':root { --fg: r\\65 d; }', 'only set custom properties'],
    ['@media all { :root { --fg: red; } }', 'only set custom properties'],
    [':root { --fg: "/* hidden */"; }', 'only set custom properties'],
    [':root { --fg: red; } /*', 'only set custom properties'],
    [`/*${'é'.repeat(maxThemeCssBytes / 2)}*/`, 'up to 1048576 bytes'],
  ])('refuses CSS outside the token gate (%#)', (input, message) => {
    expect(validateThemeCss(input)).toEqual({ ok: false, error: expect.stringContaining(message) });
  });

  it('accepts root and scheme tokens and only leading host-allowed font imports', () => {
    const importRule = '@import url("https://font.example/css2?family=Example:wght@400;500");';
    const policy = { allowedFontImports: ['https://font.example/css2'] };
    expect(validateThemeCss(importRule + css)).toMatchObject({ ok: false });
    expect(validateThemeCss(css + importRule, policy)).toMatchObject({ ok: false });
    expect(validateThemeCss(importRule.replace('font.example', 'font.example.other') + css, policy)).toMatchObject({ ok: false });
    expect(validateThemeCss(importRule + css, policy)).toEqual({ ok: true, tokens: 11 });
    expect(splitThemeCss(importRule + css, policy)).toEqual({ imports: [importRule], rules: css });
  });

  it('rejects malformed UTF-8 while accepting a UTF-8 byte input', () => {
    expect(validateThemeCss(new Uint8Array([0xc3, 0x28]))).toEqual({ ok: false, error: 'Theme CSS must be valid UTF-8.' });
    expect(validateThemeCss(new TextEncoder().encode(css))).toEqual({ ok: true, tokens: 11 });
  });

  it('validates saved values even when composeThemeCss is called without the service', () => {
    const composed = composeThemeCss([css], {
      theme: 'plain', font: 'theme', accent: null, tokenOverrides: { plain: { dark: {
        '--bg': 'url(https://example.invalid/picture.png)',
        '--jini-internal': 'red',
        '--r-sm': '14px',
      } } },
    });
    expect(validateThemeCss(composed).ok).toBe(true);
    expect(effectiveTokens([composed], 'dark').get('--bg')).toBe('#ffffff');
    expect(effectiveTokens([composed], 'dark').get('--r-sm')).toBe('14px');
    expect(effectiveTokens([composed], 'light').has('--r-sm')).toBe(false);
  });
});

describe('design-system packages', () => {
  const opts = { allowedFontImports: themeOptions.allowedFontImports };
  it.each(themeOptions.themes)('checks bundled $id directly', theme => {
    expect(checkThemePackage({ ...theme, files: {} }, opts)).toMatchObject({ ok: true });
  });

  it.each(themeOptions.themes)('can reimport exported $id with hex swatches', theme => {
    const exported = exportPackage({ name: theme.manifest.name, sheets: [theme.css], look: { font: 'theme', accent: null } }, opts);
    expect(exported.manifest.preview?.dark.border).toMatch(/^#[\da-f]{6}$/);
    expect(checkThemePackage({ ...exported, files: {} }, opts)).toMatchObject({ ok: true });
  });

  it('refuses CSS over the limit after composing valid sheets', () => {
    const options = { packageLimits: { maxThemeCssBytes: 32_768 } };
    const sheet = css.replace('system-ui', 'a'.repeat(11_000));
    expect(validateThemeCss(sheet, options).ok).toBe(true);
    expect(() => exportPackage({ name: 'Large', sheets: [sheet], look: { font: 'theme', accent: null } }, options))
      .toThrow('Theme CSS can be up to 32768 bytes.');
  });

  it.each([[0, 0], [11, 0], [13, 0], [15, 1], [null, 0]])('rejects an invalid WOFF2 header (%#)', (offset, value) => {
    const data = fontBytes();
    if (offset !== null) data[offset] = value;
    const manifest = { name: 'Test', fonts: [{ file: fontPath, family: 'Brand' }] };
    const result = checkThemePackage({ manifest, css, files: { [fontPath]: offset === null ? data.slice(0, 5) : data } });
    expect(result).toEqual({ ok: false, error: 'A font is not a valid WOFF2 file.' });
  });

  it('allows eight fonts at the host per-file limit, and rejects larger files or a ninth font', () => {
    const maxFont = 300_000;
    const options = { packageLimits: { maxPackageFonts: 8, maxPackageFontBytes: maxFont } };
    const paths = Array.from({ length: 9 }, (_, i) => `fonts/brand-${i}.woff2`);
    const fonts = paths.map(file => ({ file, family: 'Brand' }));
    const files = Object.fromEntries(paths.map(file => [file, fontBytes(maxFont)]));
    expect(checkThemePackage({ manifest: { name: 'Test', fonts: fonts.slice(0, 8) }, css, files }, options)).toMatchObject({ ok: true });
    expect(checkThemePackage({ manifest: { name: 'Test', fonts }, css, files }, options)).toEqual({ ok: false, error: 'A theme can bring up to 8 font files.' });
    files[paths[0]!] = fontBytes(maxFont + 1);
    expect(checkThemePackage({ manifest: { name: 'Test', fonts: fonts.slice(0, 1) }, css, files }, options)).toEqual({ ok: false, error: 'Each font file can be up to 300000 bytes.' });
  });

  it('requires identity tokens and a dark block', () => {
    expect(checkThemePackage({ manifest: { name: 'Test' }, css: ':root { --bg: red; }', files: {} })).toMatchObject({
      ok: false, error: expect.stringContaining('dark'),
    });
    expect(checkThemePackage({ manifest: { name: 'Test' }, css: css.replace('--font-ui:', '--optional:'), files: {} })).toMatchObject({
      ok: false, error: expect.stringContaining('--font-ui'),
    });
  });
});

it('bounds self references and deep chains without losing shallow fallbacks', () => {
  const chain = new Map(Array.from({ length: 11 }, (_, n) => [`--t${n}`, n === 10 ? 'red' : `var(--t${n + 1})`]));
  expect(resolveToken(new Map([['--a', 'var(--a)']]), '--a')).toBe('var(--a)');
  expect(resolveToken(chain, '--t0')).toBe('var(--t9)');
  expect(resolveToken(chain, '--t2')).toBe('red');
  expect(resolveToken(new Map([['--a', 'var(--missing, blue)']]), '--a')).toBe('blue');
});

it('leaves previews unresolved if var expansion would exceed the theme byte budget', () => {
  const nested = 'var(--leaf) '.repeat(100);
  const tokens = new Map([['--root', nested], ['--leaf', 'red '.repeat(100)]]);
  expect(resolveToken(tokens, '--root', 32_768)).toBe(nested);
});

it('requires an explicit schemes list to include both light and dark', () => {
  const input = { css, files: {} };
  expect(checkThemePackage({ ...input, manifest: { name: 'Test', schemes: ['light'] } })).toEqual({
    ok: false, error: 'manifest.json schemes must include light and dark.',
  });
  expect(checkThemePackage({ ...input, manifest: { name: 'Test', schemes: ['dark', 'light'] } })).toMatchObject({ ok: true });
});

it('requires each identity token in root or both scheme blocks', () => {
  const manifest = { name: 'Test' };
  const missingInDark = css.replace('--font-ui: system-ui;', '') + ':root[data-color-scheme="light"] { --font-ui: system-ui; }';
  const darkFont = ':root[data-color-scheme="dark"] { --font-ui: sans-serif; }';
  const check = (input: string) => checkThemePackage({ manifest, css: input, files: {} });
  expect(check(missingInDark)).toMatchObject({ ok: false, error: expect.stringContaining('--font-ui') });
  expect(check(missingInDark + darkFont)).toMatchObject({ ok: true });
  expect(check(css)).toMatchObject({ ok: true });
});

it('layers an imported root token above the base dark block, but honors its own scheme override', () => {
  const glide = themeOptions.themes[0]!.css;
  const imported = ':root { --surface: #ffffff; } :root[data-color-scheme="light"] { --surface: #abcdef; }';
  const sheets = [glide, imported];
  const options = { allowedFontImports: themeOptions.allowedFontImports };
  expect(effectiveTokens(sheets, 'dark', options).get('--surface')).toBe('#ffffff');
  const composed = composeThemeCss(sheets, { font: 'theme', accent: null }, options);
  expect(effectiveTokens([composed], 'dark', options).get('--surface')).toBe('#ffffff');
  expect(effectiveTokens([composed], 'light', options).get('--surface')).toBe('#abcdef');
});

it.each([[16, 0], [20, 0], [20, 3], [28, 51], [36, 1], [44, 1]])(
  'rejects an incoherent WOFF2 envelope field at byte %i with value %i',
  (offset, value) => {
    const data = fontBytes();
    new DataView(data.buffer).setUint32(offset, value);
    expect(isWoff2(data)).toBe(false);
  },
);

it('exports the shared font rules and exposes the default aggregate font allowance', () => {
  expect(isThemeFontPath(fontPath)).toBe(true);
  expect(isThemeFontPath('fonts/../brand.woff2')).toBe(false);
  expect(isThemeFont({ file: fontPath, family: 'Brand', weight: '400', style: 'normal' })).toBe(true);
  expect(isWoff2(fontBytes())).toBe(true);
  expect(maxPackageTotalFontBytes).toBe(33_554_432);
});
