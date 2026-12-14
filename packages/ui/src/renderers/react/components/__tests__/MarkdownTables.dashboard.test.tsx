import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { ArtifactView } from '../ArtifactView.js';
import { MarkdownHtml } from '../MarkdownHtml.js';
import { createDefaultRendererRegistry } from '../../../renderers/index.js';
import { renderMarkdownToSafeHtml } from '../../../renderers/markdown.js';
import type { ArtifactFile, ArtifactManifest } from '../../../types.js';
import { expectDashboardTable } from '../../../../features/interactive-ui/__tests__/dashboard-table-expectations.js';

const LONG_NAME = 'Spring launch - prospecting - lookalike 3% - EU';
const TABLE = [
  '| Campaign | Spend | Clicks | CTR | Notes |',
  '| --- | --- | ---: | --- | --- |',
  `| ${LONG_NAME} | $12,840.50 | 48210 | 3.1% | **Scaling** [brief](https://example.com/b) |`,
  '| Brand search | $5,400 | 1,290 | 8.7% | n/a |',
  '| Retargeting | - | 210 | 0.9% | Paused & "held" |',
].join('\n');
const manifest: ArtifactManifest = {
  version: 1, kind: 'markdown-document', title: 'Report', entry: 'report.md', renderer: 'markdown', exports: [],
};

function parse(markdown: string): HTMLElement {
  const host = document.createElement('div');
  host.innerHTML = renderMarkdownToSafeHtml({ markdown });
  return host;
}

describe('artifact markdown tables', () => {
  afterEach(() => {
    document.head.replaceChildren();
  });

  it('render in the dashboard frame, with ArtifactView injecting the shared stylesheet', () => {
    const file: ArtifactFile = { name: 'report.md', kind: 'text', content: TABLE, manifest };
    const { container } = render(<ArtifactView file={file} registry={createDefaultRendererRegistry()} />);
    expect(document.head.querySelectorAll('style[data-jini-data-table-styles]')).toHaveLength(1);
    const frame = container.querySelector('.md-table-wrap')!;
    const firstRow = frame.querySelector('tbody tr')!;
    expectDashboardTable({ frame, numericCell: firstRow.children[1], textCell: firstRow.children[0] });
  });

  it('marks whole-number columns numeric without rewriting the author text; mixed text columns stay left', () => {
    const host = parse(TABLE);
    expect(Array.from(host.querySelectorAll('thead th'), (cell) => cell.getAttribute('data-numeric')))
      .toEqual([null, 'true', 'true', 'true', null]);
    expect(Array.from(host.querySelectorAll('tbody tr:nth-child(2) td'), (cell) => cell.textContent))
      .toEqual(['Brand search', '$5,400', '1,290', '8.7%', 'n/a']);
    expect(host.querySelector('tbody tr:nth-child(1) td:nth-child(3)')).toHaveAttribute('style', 'text-align:right');
  });

  it('wraps text cells for truncation with a plain-text title, keeping inline markup and escaping', () => {
    const host = parse(TABLE);
    const first = host.querySelector('tbody td')!;
    expect(first).toHaveAttribute('title', LONG_NAME);
    expect(first.firstElementChild).toHaveClass('jini-ui-data-table-cell-text');
    const notes = host.querySelector('tbody tr td:last-child')!;
    expect(notes.querySelector('.jini-ui-data-table-cell-text strong')).toHaveTextContent('Scaling');
    expect(notes.querySelector('a')).toHaveAttribute('href', 'https://example.com/b');
    expect(notes).not.toHaveAttribute('title');
    expect(host.querySelector('tbody tr:nth-child(3) td:last-child')!.textContent).toBe('Paused & "held"');
    expect(host.querySelector('tbody tr:nth-child(2) td:nth-child(2)')).not.toHaveAttribute('title');
  });

  it('decorates each table on its own when a document has several', () => {
    const host = parse(`${TABLE}\n\nBetween.\n\n| Channel | Leads |\n| --- | --- |\n| Email | 4200 |`);
    const frames = host.querySelectorAll('.md-table-wrap.jini-ui-data-table-frame > .jini-ui-data-table-scroll > table.md-table.jini-ui-data-table');
    expect(frames).toHaveLength(2);
    expect(Array.from(frames[1]!.querySelectorAll('[data-numeric="true"]'), (cell) => cell.textContent)).toEqual(['Leads', '4200']);
  });

  it('MarkdownHtml calls the injected styles hook and hands its ref the wrapper, in place of the real hook', () => {
    const fakeRef = vi.fn();
    const html = renderMarkdownToSafeHtml({ markdown: TABLE });
    const { container } = render(
      <MarkdownHtml className="doc" html={html} useDataTableStylesRefHook={() => fakeRef} />,
    );
    const wrapper = container.firstElementChild!;
    expect(fakeRef).toHaveBeenCalledWith(wrapper);
    expect(wrapper.querySelector('.jini-ui-data-table-frame table')).not.toBeNull();
    expect(document.head.querySelectorAll('style[data-jini-data-table-styles]')).toHaveLength(0);
  });
});
