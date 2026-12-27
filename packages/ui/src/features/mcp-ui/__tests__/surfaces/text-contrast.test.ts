// The accent is a host's fill colour and may be very light; text painted with it is unreadable on a
// light card. Text must resolve through a text token (or the ink meant for an accent fill).
import { describe, expect, it } from 'vitest';
import { renderSurfaceDocument } from '../../surfaces/document.js';
import { applyHostSurfaceTokens } from '../../surfaces/host-theme.js';

const surface = (): string =>
  applyHostSurfaceTokens({
    html: renderSurfaceDocument({ title: 'T', bodyHtml: '', script: '', app: { appName: 'a', appVersion: '1' } }),
    tokens: { '--jini-mcpui-accent': '#ffee88' },
  });

/** Every `color:` declaration (not `border-color`, `accent-color` or `background`) in the document. */
const textColors = (html: string): string[] =>
  [...html.matchAll(/(?<![-\w])color:\s*([^;}]+)/g)].map((match) => match[1]!.trim());

describe('surface text colours with a light host accent', () => {
  it('never paints text with the fill accent', () => {
    expect(textColors(surface()).filter((value) => /--jini-mcpui-accent(?!-ink)/.test(value))).toEqual([]);
  });

  it('paints a partial (declined or expired) status with the text colour, weighted apart from done', () => {
    expect(surface()).toContain('.mcpui-status[data-state="partial"] { color: var(--jini-mcpui-text); font-weight: 500; }');
  });
});
