import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { launchChromiumOrSkip } from './browser-host.mjs';

test('the bridge resolves omitted theme tokens against real admin CSS in either scheme', async (t) => {
  const browser = await launchChromiumOrSkip(t);
  if (!browser) return;
  const { themeBridgeCss } = await import('../../../packages/theming/dist/fallback.js');
  const page = await browser.newPage();
  const style = (file) => readFileSync(new URL(`../../../packages/ui/src/styles/${file}`, import.meta.url), 'utf8');
  const light = { bg: '#eeeeee', surface: '#ffffff', text: '#111111', muted: '#555555', border: '#777777',
    primary: '#111111', primaryInk: '#ffffff', success: '#112233', danger: '#445566', warning: '#778899' };
  const theme = { light, dark: { ...light, bg: '#171717', surface: '#242424' }, fonts: { body: 'sans-serif', heading: 'serif' } };
  const bridge = themeBridgeCss(theme);
  await page.setContent(`<style>${style('variables.css')}
${style('admin.css').replace('@import "./variables.css";', '')}</style><style>${bridge}</style>
<style>:root { --bg: #abcdef; }</style>`);

  const colors = await page.evaluate(() => ['light', 'dark'].map(scheme => {
    const root = document.documentElement;
    root.dataset.colorScheme = scheme;
    const computed = getComputedStyle(root);
    return ['--jini-bg', '--jini-bg-panel'].map(key => computed.getPropertyValue(key).trim());
  }));
  assert.deepEqual(colors, [['#abcdef', '#ffffff'], ['#abcdef', '#242424']]);
});
