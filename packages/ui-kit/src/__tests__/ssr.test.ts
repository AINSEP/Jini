/** Server rendering (node environment, no DOM): overlays render in place instead of portalling. */
import { createElement as h } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Menu } from '../react/index.js';

describe('server rendering without a document', () => {
  it('renders a closed menu trigger without needing a browser portal target', () => {
    const html = renderToString(h(Menu, {
      label: 'Report actions', items: [{ id: 'archive', label: 'Archive report', onPress: () => {} }],
    }));
    expect(html).toContain('aria-label="Report actions"');
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('Archive report');
  });

});
