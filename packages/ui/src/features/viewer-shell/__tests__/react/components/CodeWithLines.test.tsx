import { render, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CodeWithLines } from '../../../react/components/CodeWithLines.js';

describe('CodeWithLines', () => {
  it('renders a line-number gutter matching the text', () => {
    const { container } = render(<CodeWithLines text={'a\nb\nc'} />);
    const gutter = container.querySelector('.gutter');
    const lines = container.querySelector('.lines');
    expect(gutter?.textContent).toBe('1\n2\n3');
    expect(lines?.textContent).toBe('a\nb\nc');
  });

  it('keeps the gutter aligned with a trailing newline', () => {
    const { container } = render(<CodeWithLines text={'a\nb\n'} />);
    const gutter = container.querySelector('.gutter');
    expect(gutter?.textContent).toBe('1\n2\n3');
  });

  it('renders a single-line gutter for a one-line file', () => {
    const { container } = render(<CodeWithLines text="only line" />);
    expect(container.querySelector('.gutter')?.textContent).toBe('1');
  });

  it('wraps as one grid row per line, numbering each line once', () => {
    const { container } = render(<CodeWithLines text={'a\nb\nc'} wrap />);
    expect(container.querySelector('.jini-code-viewer--wrap')).not.toBeNull();
    const numbers = container.querySelectorAll('.jini-code-viewer__line-number');
    expect(Array.from(numbers).map((el) => el.textContent)).toEqual(['1', '2', '3']);
    expect(container.querySelector('.gutter')).toBeNull();
  });
});

describe('CodeWithLines highlighting', () => {
  const highlighter = {
    highlight: async () => '<pre class="shiki"><code><span class="line"><span style="color:red">a</span></span>\n<span class="line">b</span></code></pre>',
  };

  it.each([false, true])('shows the highlighter tokens and keeps the line numbers (wrap: %s)', async wrap => {
    const { container } = render(<CodeWithLines text={'a\nb'} language="ts" highlighter={highlighter} wrap={wrap} />);
    await waitFor(() => expect(container.querySelector('[style*="color"]')?.textContent).toBe('a'));
    expect(container.querySelectorAll('.line')).toHaveLength(2);
  });

  it('keeps plain text for a language the highlighter does not know', async () => {
    const { container } = render(<CodeWithLines text="a" language="cobol" highlighter={{ highlight: async () => '' }} />);
    await Promise.resolve();
    expect(container.querySelector('.lines')?.textContent).toBe('a');
  });
});
