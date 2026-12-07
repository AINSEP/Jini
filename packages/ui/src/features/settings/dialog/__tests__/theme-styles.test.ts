import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const readCss = (path: string): string => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const settings = readCss('../styles/settings-dialog.css');
const tabbed = readCss('../../../tabbed-dialog/styles/tabbed-dialog.css');
const theme = readCss('../../../../styles/variables.css');

it('lets the host set settings-dialog and tab-header weights', () => {
  for (const css of [settings, tabbed]) {
    const weights = [...css.matchAll(/font-weight:\s*([^;]+);/g)].map(([, value]) => value);
    expect(weights.length).toBeGreaterThan(0);
    expect(weights.filter((value) => !/^(?:inherit|var\(--(?:weight|jini-font-weight)-)/.test(value ?? ''))).toEqual([]);
  }
});

it('paints the native select chevron with the control text color', () => {
  const rule = settings.match(/select\.jini-input\s*\{([^}]+)\}/)?.[1];
  expect(rule).toMatch(/background-image:[^;]*currentColor/);
  // Embedded SVG images do not inherit their element's color, even with stroke="currentColor".
  expect(rule).not.toMatch(/data:image/);
  expect(theme.match(/--jini-control-chevron-image:[^;\n]+/)?.[0]).toContain('currentColor');
});
