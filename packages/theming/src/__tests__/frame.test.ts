import { expect, it } from 'vitest';
import { createGlassTheme, glassTheme } from '../glass.js';
import { checkThemePackage, composeThemeCss, effectiveTokens } from '../package.js';
import { createAppearance } from '../server/index.js';
import { css, themeOptions } from './fixtures.js';

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const backdrop = { light: './images/day.png', dark: 'images/night.png' };
const manifest = { name: 'Framed', backdrop, layout: { navigation: 'pill', topbar: 'separate', later: true } };
const files = { 'images/day.png': png, 'images/night.png': png };

it('accepts pictures and a layout, and refuses a missing or mislabelled picture', () => {
  const checked = checkThemePackage({ manifest, css, files });
  expect(checked.ok && checked.value.backdrop).toEqual({ light: 'images/day.png', dark: 'images/night.png' });
  expect(checked.ok && checked.value.layout).toEqual({ navigation: 'pill', topbar: 'separate' });
  expect(checkThemePackage({ manifest, css, files: { 'images/day.png': png } }).ok).toBe(false);
  expect(checkThemePackage({ manifest, css, files: { ...files, 'images/night.png': new Uint8Array(12) } }).ok).toBe(false);
  expect(checkThemePackage({ manifest: { name: 'No', layout: { navigation: 'top' } }, css, files }).ok).toBe(false);
});

const mapStore = (saved = new Map<string, Uint8Array>()) => ({
  read: async (key: string) => saved.get(key),
  write: async (key: string, bytes: Uint8Array) => { saved.set(key, bytes); },
  remove: async (key: string) => { saved.delete(key); },
});

it('keeps pictures and layout through import and export, and removes the files with the theme', async () => {
  const saved = new Map<string, Uint8Array>();
  const service = createAppearance(mapStore(saved), themeOptions);
  const encoded = btoa(String.fromCharCode(...png));
  const state = await service.importTheme({ package: {
    manifest, css, images: { 'images/day.png': encoded, 'images/night.png': encoded },
  } });
  const id = state.theme;
  expect(state.themes.find(theme => theme.id === id)?.layout).toEqual({ navigation: 'pill', topbar: 'separate' });
  expect((await service.backdrop({ id })).backdrop?.dark).toBe(`data:image/png;base64,${encoded}`);
  const exported = await service.exportActive();
  expect(exported.manifest.backdrop).toEqual({ light: 'images/light.png', dark: 'images/dark.png' });
  expect(exported.images).toEqual({ 'images/light.png': encoded, 'images/dark.png': encoded });
  await service.remove({ id });
  expect([...saved.keys()]).toEqual(['appearance.json']);
});

it('takes the pictures of a host for Glass, checks them, and serves them to the page', async () => {
  const picture = { type: 'png' as const, bytes: png };
  const theme = createGlassTheme({ pictures: { light: picture, dark: picture } });
  expect(theme.manifest.backdrop).toEqual({ light: 'images/light.png', dark: 'images/dark.png' });
  const memory = { read: async () => undefined, write: async () => {}, remove: async () => {} };
  const service = createAppearance(memory, { themes: [theme] });
  const url = `data:image/png;base64,${btoa(String.fromCharCode(...png))}`;
  expect(await service.backdrop({ id: 'glass' })).toEqual({ backdrop: { light: url, dark: url } });
  expect(await createAppearance(memory, { themes: [glassTheme] }).backdrop({ id: 'glass' })).toEqual({});
  expect(() => createGlassTheme({ pictures: { light: picture, dark: { type: 'webp', bytes: png } } }))
    .toThrow('Glass dark picture: A backdrop picture does not match its file type.');
  expect(() => createGlassTheme({ pictures: { light: picture, dark: picture }, packageLimits: { maxPackageImageBytes: 4 } }))
    .toThrow('Glass light picture: Each backdrop picture can be up to 4 bytes.');
});

it('keeps the pictures and layout of the built-in under a pasted theme', async () => {
  const picture = { type: 'png' as const, bytes: png };
  const theme = createGlassTheme({ pictures: { light: picture, dark: picture } });
  const service = createAppearance(mapStore(), { themes: [theme] });
  const state = await service.importTheme({ name: 'Copy', css });
  const layout = { navigation: 'pill', topbar: 'separate' };
  expect(state.themes.find(item => item.id === state.theme)?.layout).toEqual(layout);
  const encoded = btoa(String.fromCharCode(...png));
  expect((await service.backdrop({ id: state.theme })).backdrop?.dark).toBe(`data:image/png;base64,${encoded}`);
  const exported = await service.exportActive();
  expect(exported.manifest.layout).toEqual(layout);
  expect(exported.images).toEqual({ 'images/light.png': encoded, 'images/dark.png': encoded });
});

it('returns to the theme a removed one was layered on, not to the default', async () => {
  const service = createAppearance(mapStore(), themeOptions);
  await service.set({ theme: 'mono' });
  const { theme } = await service.importTheme({ name: 'Copy', css });
  expect((await service.remove({ id: theme })).theme).toBe('mono');
});

it('offers clearer panels without changing the default Glass', () => {
  const clear = createGlassTheme({ panels: 'clear' });
  expect(checkThemePackage({ manifest: clear.manifest, css: clear.css, files: {} }).ok).toBe(true);
  expect(effectiveTokens([clear.css], 'dark').get('--shell-opacity')).toBe('65%');
  expect(effectiveTokens([clear.css], 'light').get('--ok')).toBe('#0f4720');
  expect(effectiveTokens([clear.css], 'dark').get('--ok')).toBe('#d3f5ce');
  expect(effectiveTokens([glassTheme.css], 'dark').get('--shell-opacity')).toBe('70%');
});

it('gives the pill navigation readable ink when the owner picks an accent', () => {
  const composed = composeThemeCss([glassTheme.css], { font: 'theme', accent: '#102030' });
  expect(effectiveTokens([composed], 'light').get('--nav-pill-ink')).toBe('#ffffff');
});

type Rgb = [number, number, number];
type Paint = { colour: Rgb; alpha: number };

function paint(value: string, tokens: ReadonlyMap<string, string>): Paint {
  const hex = /^#([0-9a-f]{6})$/i.exec(value)?.[1];
  if (hex) return { colour: [0, 2, 4].map(at => parseInt(hex.slice(at, at + 2), 16)) as Rgb, alpha: 1 };
  const rgb = /^rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)$/.exec(value);
  if (rgb) return { colour: [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])], alpha: Number(rgb[4]) };
  const mix = /^color-mix\(in srgb, var\(--highlight\) (\d+)%, transparent\)$/.exec(value)!;
  return { colour: paint(tokens.get('--highlight')!, tokens).colour, alpha: Number(mix[1]) / 100 };
}

const over = (top: Paint, under: Rgb): Rgb => top.colour.map((value, at) => value * top.alpha + under[at]! * (1 - top.alpha)) as Rgb;

function luminance(colour: Rgb): number {
  const [r, g, b] = colour.map(value => value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

const ratio = (a: Rgb, b: Rgb): number => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);

// Text colours and the layers each is drawn on, bottom first, above a panel.
// --card-sheen is strongest at the top edge of a card, over its surface.
const plain = [[], ['--surface'], ['--surface', '--surface-2'],
  ['--surface', '--card-sheen'], ['--surface', '--card-sheen', '--surface-2']];
const layers: Record<string, string[][]> = {
  '--fg': [...plain, ['--surface', '--surface-3'], ['--nav-bg'], ['--nav-bg', '--nav-active-bg'], ['--chat-user-bubble']],
  '--fg-2': plain, '--muted': plain, '--faint': plain, '--warning': plain,
  '--ok': [['--ok-bg']], '--danger': [['--danger-bg']],
};

// The worst that can sit behind a panel is all black or all white; brightness is the only filter step
// that changes those two, so compositing over them bounds every host picture and the gradient.
it.each(['light', 'dark'] as const)('keeps %s Glass text at 4.5:1 over any picture', scheme => {
  const tokens = effectiveTokens([glassTheme.css], scheme);
  const fill = (name: string): Paint =>
    ({ ...paint(tokens.get(`--${name}-tint`)!, tokens), alpha: parseFloat(tokens.get(`--${name}-opacity`)!) / 100 });
  const low: string[] = [];
  // The large panels, then the nearly solid dialogs and menus.
  for (const [name, picture] of [['shell', 0], ['shell', 255], ['float', 0], ['float', 255]] as const) {
    const behind = Math.min(255, picture * Number(tokens.get('--shell-brightness')));
    const sheet = over(fill(name), [behind, behind, behind]);
    for (const [ink, stacks] of Object.entries(layers)) {
      for (const stack of stacks) {
        const ground = stack.reduce((under, name) => over(paint(tokens.get(name)!, tokens), under), sheet);
        const contrast = ratio(paint(tokens.get(ink)!, tokens).colour, ground);
        if (contrast < 4.5) low.push(`${ink} on ${stack.join('+') || 'panel'} over ${name} ${picture}: ${contrast.toFixed(2)}`);
      }
    }
  }
  expect(low).toEqual([]);
});
