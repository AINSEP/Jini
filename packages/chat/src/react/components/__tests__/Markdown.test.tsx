import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Markdown } from '../Markdown.js';
import { CHAT_PANE_STYLES } from '../../features/chat-pane/styles.js';

/**
 * @file jsdom implements no real layout engine — `scrollWidth`/`clientWidth`/`ResizeObserver` are
 * either always 0 or entirely absent — so the wide-table pop-out tests below fake `ResizeObserver`
 * and stub the measured element's box metrics directly, the same "control the inputs, assert the
 * derived state" approach a downstream admin host's own overflow-detection hook test uses for the
 * identical jsdom gap (this package cannot import that test helper — it lives downstream — so the
 * technique is duplicated here, not the code under test).
 */
type ResizeCallback = () => void;

function installFakeResizeObserver(): { trigger: () => void } {
  let callback: ResizeCallback = () => {};
  class FakeResizeObserver {
    constructor(cb: ResizeCallback) {
      callback = cb;
    }
    observe() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  return { trigger: () => callback() };
}

function stubBoxWidth(el: Element, metrics: { scrollWidth: number; clientWidth: number }) {
  Object.defineProperty(el, 'scrollWidth', { value: metrics.scrollWidth, configurable: true });
  Object.defineProperty(el, 'clientWidth', { value: metrics.clientWidth, configurable: true });
}

describe('Markdown', () => {
  it('renders inline code inside bold and italic without leaving backticks or losing following spans', () => {
    const { container } = render(<Markdown>{'**`theme_rescan`:** and *Home at `/`:* then **ready**.'}</Markdown>);
    expect(container.querySelector('strong code')).toHaveTextContent('theme_rescan');
    expect(container.querySelector('em code')).toHaveTextContent('/');
    expect(container.textContent).toBe('theme_rescan: and Home at /: then ready.');
    expect(screen.getByText('ready', { selector: 'strong' })).toBeInTheDocument();
  });

  it('renders headings, paragraphs, and inline emphasis', () => {
    render(<Markdown>{'# Title\n\nSome **bold** and *italic* text.'}</Markdown>);
    expect(screen.getByRole('heading', { level: 1, name: 'Title' })).toBeInTheDocument();
    expect(screen.getByText('bold', { selector: 'strong' })).toBeInTheDocument();
    expect(screen.getByText('italic', { selector: 'em' })).toBeInTheDocument();
  });

  it.each([4, 5, 6])('recognizes an H%i immediately after a paragraph', (level) => {
    const marker = '#'.repeat(level);
    render(<Markdown>{['Intro', marker + ' Details', '', marker + 'Literal'].join('\n')}</Markdown>);
    expect(screen.getByText('Intro', { selector: 'p' })).toBeInTheDocument();
    expect(screen.getAllByRole('heading')).toEqual([screen.getByRole('heading', { level, name: 'Details' })]);
    expect(screen.getByText(marker + 'Literal', { selector: 'p' })).toBeInTheDocument();
  });

  it('keeps lower-level heading markers verbatim inside a code fence', () => {
    const { container } = render(<Markdown>{['```', '###### Inside', '```'].join('\n')}</Markdown>);
    expect(container.querySelector('pre code')?.textContent).toBe('###### Inside');
    expect(screen.queryByRole('heading')).toBeNull();
  });

  // Regression: `_[^_]+_` matched intraword, so a secrets table row `ANALYTICS_ROOT_KEY_SEED`
  // rendered as `ANALYTICS<em>ROOT</em>KEY_SEED` — underscores eaten, name unreadable. CommonMark
  // forbids an intraword `_` from opening or closing emphasis; only `*` may.
  it('renders SNAKE_CASE identifiers literally, in prose and in table cells', () => {
    const { container } = render(
      <Markdown>
        {'Set ANALYTICS_ROOT_KEY_SEED and my_var_name.\n\n| Name | Set |\n| --- | --- |\n| ANALYTICS_ROOT_KEY_SEED | yes |'}
      </Markdown>,
    );
    expect(container.querySelector('em')).toBeNull();
    expect(container.querySelector('p')?.textContent).toBe('Set ANALYTICS_ROOT_KEY_SEED and my_var_name.');
    expect(container.querySelector('td')?.textContent).toBe('ANALYTICS_ROOT_KEY_SEED');
  });

  it('still renders word-bounded _underscore_ emphasis, including one spanning a snake_case word', () => {
    const { container } = render(<Markdown>{'an _italic_ word and _uses snake_case_ here, not __init__'}</Markdown>);
    expect([...container.querySelectorAll('em')].map((em) => em.textContent)).toEqual(['italic', 'uses snake_case']);
    expect(container.textContent).toContain('not __init__');
  });

  it('renders fenced code blocks verbatim without inline-parsing their contents', () => {
    render(<Markdown>{'```ts\nconst x = 1;\n```'}</Markdown>);
    expect(screen.getByText('const x = 1;')).toBeInTheDocument();
  });

  it('renders unordered and ordered lists', () => {
    render(<Markdown>{'- first\n- second\n\n1. one\n2. two'}</Markdown>);
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
  });

  it('renders bare autolinks as anchors', () => {
    render(<Markdown>{'see https://example.com/docs for more'}</Markdown>);
    const link = screen.getByRole('link', { name: 'https://example.com/docs' });
    expect(link).toHaveAttribute('href', 'https://example.com/docs');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it.each(['.', ',', ';', ':', '!', '?', ')', ']', '"', "'", '”', '’', ']).?!'])(
    'renders trailing %s as plain text after a bare autolink',
    (suffix) => {
      const href = 'https://example.com/docs';
      const text = `see ${href}${suffix}`;
      const { container } = render(<Markdown>{text}</Markdown>);
      const link = screen.getByRole('link', { name: href });
      expect(link).toHaveAttribute('href', href);
      expect(link.nextSibling?.nodeType).toBe(Node.TEXT_NODE);
      expect(link.nextSibling?.textContent).toBe(suffix);
      expect(container.textContent).toBe(text);
    },
  );

  it.each([
    ['See (', 'https://en.wikipedia.org/wiki/Foo_(bar)', ').'],
    ['See ', 'https://example.com/Foo_(bar_(baz))', '.'],
    ['See [', 'http://[::1]', '].'],
    ['See ', 'https://example.com/docs', ', then continue.'],
    ['See "', 'https://example.com/search?q=one,two&next=a:b', '!"'],
  ])('preserves the full URL and surrounding prose in %s%s%s', (prefix, href, suffix) => {
    const text = prefix + href + suffix;
    const { container } = render(<Markdown>{text}</Markdown>);
    const link = screen.getByRole('link', { name: href });
    expect(link).toHaveAttribute('href', href);
    expect(link.nextSibling?.textContent).toBe(suffix);
    expect(container.textContent).toBe(text);
  });

  it('renders a bare scheme followed by punctuation as plain text', () => {
    const text = 'Example: https://.';
    const { container } = render(<Markdown>{text}</Markdown>);
    expect(screen.queryByRole('link')).toBeNull();
    expect(container.textContent).toBe(text);
  });

  it.each(['.', ',', ';', ':', '!', '?', ')', '?!', ').'])(
    'leaves trailing %s outside a bare autolink',
    (suffix) => {
      const href = 'https://example.com/docs';
      const text = `See ${href}${suffix} Then continue.`;
      const { container } = render(<Markdown>{text}</Markdown>);
      expect(screen.getByRole('link', { name: href })).toHaveAttribute('href', href);
      expect(container.textContent).toBe(text);
    },
  );

  it('keeps the balanced parentheses of a bare Wikipedia URL inside an enclosing sentence', () => {
    const href = 'https://en.wikipedia.org/wiki/Mercury_(planet)';
    const text = `Read the article (${href}).`;
    const { container } = render(<Markdown>{text}</Markdown>);
    expect(screen.getByRole('link', { name: href })).toHaveAttribute('href', href);
    expect(container.textContent).toBe(text);
  });

  it('keeps nested parentheses and interior query punctuation in a bare URL', () => {
    const href = 'https://example.com/item_(part_(2))?q=hello,world&next=a:b';
    const text = `See ${href}!`;
    const { container } = render(<Markdown>{text}</Markdown>);
    expect(screen.getByRole('link', { name: href })).toHaveAttribute('href', href);
    expect(container.textContent).toBe(text);
  });

  it('leaves a bare scheme with only sentence punctuation as text', () => {
    const text = 'Example: https://.';
    const { container } = render(<Markdown>{text}</Markdown>);
    expect(screen.queryByRole('link')).toBeNull();
    expect(container.textContent).toBe(text);
  });

  it('gives another website no new-tab icon: the link itself already opens a new tab', () => {
    render(<Markdown>{'see [docs](https://example.com/docs) and https://example.com/more'}</Markdown>);
    expect(screen.queryByRole('link', { name: 'Open in new tab' })).toBeNull();
    expect(screen.getAllByRole('link')).toHaveLength(2);
  });

  // Regression (demo dry-run 2026-10-05): the renderer had no `[label](url)` rule at all, so an
  // assistant reply ending "([edit](/admin/pages/get-in-touch-test))" showed the raw markdown.
  // Owner 2026-11-21 (reverses 2026-10-08): a link to the owner's own site or admin navigates this
  // tab when its text is clicked, and a small icon right after it opens a new tab. Other websites
  // keep opening a new tab.
  it('renders a relative markdown link wrapped in parentheses as an in-place anchor with a new-tab icon', () => {
    const { container } = render(<Markdown>{'Page created ([edit](/admin/pages/get-in-touch-test)).'}</Markdown>);
    const link = screen.getByRole('link', { name: 'edit' });
    expect(link).toHaveAttribute('href', '/admin/pages/get-in-touch-test');
    expect(link).not.toHaveAttribute('target');
    const icon = screen.getByRole('link', { name: 'Open in new tab' });
    expect(icon).toHaveAttribute('href', '/admin/pages/get-in-touch-test');
    expect(icon).toHaveAttribute('target', '_blank');
    expect(icon).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link.nextElementSibling).toBe(icon);
    expect(container.querySelector('p')).toHaveTextContent('Page created (edit).');
  });

  it('treats an absolute link to this same origin as the owner’s own and adds the icon', () => {
    const own = `${window.location.origin}/admin/posts`;
    render(<Markdown>{`See [posts](${own}) and ${own}/x`}</Markdown>);
    expect(screen.getByRole('link', { name: 'posts' })).not.toHaveAttribute('target');
    expect(screen.getByRole('link', { name: `${own}/x` })).not.toHaveAttribute('target');
    expect(screen.getAllByRole('link', { name: 'Open in new tab' })).toHaveLength(2);
  });

  it('renders a CommonMark-escaped leading slash as an in-place link', () => {
    render(<Markdown>{String.raw`Open [the workspace](\/workspace?x=1).`}</Markdown>);
    const link = screen.getByRole('link', { name: 'the workspace' });
    expect(link).toHaveAttribute('href', '/workspace?x=1');
    expect(link).not.toHaveAttribute('target');
  });

  it('checks the link policy after unescaping a destination', () => {
    const source = String.raw`[external](\/\/example.test/x) [backslash](/\\example.test/x) [script](javascript\:bad)`;
    const { container } = render(<Markdown>{source}</Markdown>);
    expect(container.querySelector('a')).toBeNull();
    expect(container.querySelector('p')).toHaveTextContent(source);
  });

  it('opens an absolute markdown link in a new tab and keeps balanced parentheses in its URL', () => {
    render(<Markdown>{'See [the spec](https://example.com/wiki/Foo_(bar)) now.'}</Markdown>);
    const link = screen.getByRole('link', { name: 'the spec' });
    expect(link).toHaveAttribute('href', 'https://example.com/wiki/Foo_(bar)');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('keeps a same-document #anchor link in place', () => {
    render(<Markdown>{'Jump to [details](#details).'}</Markdown>);
    const link = screen.getByRole('link', { name: 'details' });
    expect(link).toHaveAttribute('href', '#details');
    expect(link).not.toHaveAttribute('target');
    expect(screen.queryByRole('link', { name: 'Open in new tab' })).toBeNull();
  });

  it('renders inline markup inside a markdown link label', () => {
    render(<Markdown>{'[**Open** `page`](/admin/pages/x)'}</Markdown>);
    const link = screen.getByRole('link', { name: 'Open page' });
    expect(link.querySelector('strong')).toHaveTextContent('Open');
    expect(link.querySelector('code')).toHaveTextContent('page');
  });

  it('leaves a markdown link with an unsafe scheme or protocol-relative URL as plain text', () => {
    const { container } = render(<Markdown>{'[a](javascript:alert(1)) [b](//evil.example/x) [c](data:text/html,x)'}</Markdown>);
    expect(container.querySelector('a')).toBeNull();
    expect(container.querySelector('p')).toHaveTextContent('[a](javascript:alert(1)) [b](//evil.example/x) [c](data:text/html,x)');
  });

  it('renders a blockquote and a horizontal rule', () => {
    const { container } = render(<Markdown>{'> quoted line\n\n---\n\nafter'}</Markdown>);
    expect(container.querySelector('blockquote')).toHaveTextContent('quoted line');
    expect(container.querySelector('hr')).toBeInTheDocument();
  });

  it('renders an unlabeled fenced code block with no data-lang', () => {
    const { container } = render(<Markdown>{'```\nplain\n```'}</Markdown>);
    const code = container.querySelector('code');
    expect(code).not.toHaveAttribute('data-lang');
    expect(code).toHaveTextContent('plain');
  });

  it('renders an unterminated fenced code block (no closing fence) verbatim to end of input', () => {
    render(<Markdown>{'```ts\nconst x = 1;'}</Markdown>);
    expect(screen.getByText('const x = 1;')).toBeInTheDocument();
  });

  it('renders a blockquote that runs to the very end of input with no trailing block', () => {
    const { container } = render(<Markdown>{'> only a quote'}</Markdown>);
    expect(container.querySelector('blockquote')).toHaveTextContent('only a quote');
  });

  it('renders an unordered list that runs to the very end of input with no trailing block', () => {
    render(<Markdown>{'- solo item'}</Markdown>);
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });

  it('renders an ordered list followed by more content (list ends via a non-matching line, not end-of-input)', () => {
    render(<Markdown>{'1. one\n2. two\n\nafter the list'}</Markdown>);
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText('after the list')).toBeInTheDocument();
  });

  it('keeps a loose numbered list (blank lines between items) as one list, numbered 1..n', () => {
    const { container } = render(<Markdown>{'Intro.\n\n1. **one** – a\n\n2. **two** – b\n\n3. three'}</Markdown>);
    const lists = container.querySelectorAll('ol');
    expect(lists).toHaveLength(1);
    expect(lists[0]!.querySelectorAll('li')).toHaveLength(3);
    expect(lists[0]).not.toHaveAttribute('start');
  });

  it('keeps the author number when an ordered list does not start at 1', () => {
    const { container } = render(<Markdown>{'Para.\n\n4. four\n5. five\n\nafter'}</Markdown>);
    const list = container.querySelector('ol');
    expect(list).toHaveAttribute('start', '4');
    expect(list!.querySelectorAll('li')).toHaveLength(2);
    expect(screen.getByText('after')).toBeInTheDocument();
  });

  it('ends a paragraph early when a new block starts on the very next line with no blank-line separator', () => {
    render(<Markdown>{'a paragraph line\n# Heading right after'}</Markdown>);
    expect(screen.getByRole('heading', { level: 1, name: 'Heading right after' })).toBeInTheDocument();
    expect(screen.getByText('a paragraph line')).toBeInTheDocument();
  });

  it('strips the quote marker from every blockquote line', () => {
    const { container } = render(<Markdown>{'> q1\n>q2'}</Markdown>);
    expect(container.innerHTML).toBe('<blockquote>q1\nq2</blockquote>');
  });

  it('renders - and * bullets as one unordered list with the markers stripped', () => {
    const { container } = render(<Markdown>{'- a\n* b'}</Markdown>);
    expect(container.innerHTML).toBe('<ul><li>a</li><li>b</li></ul>');
  });

  it('renders bold that wraps onto the next line of a list item, with no raw asterisks', () => {
    const { container } = render(<Markdown>{'- **Grafana Cloud (instance ID +\n  token)** default\n- Token only\n\n1. **No\n   auth**'}</Markdown>);
    expect(container.querySelectorAll('ul > li')).toHaveLength(2);
    expect(container.querySelector('ul > li strong')).toHaveTextContent('Grafana Cloud (instance ID + token)');
    expect(container.querySelector('ol > li strong')).toHaveTextContent('No auth');
    expect(container.textContent).not.toContain('**');
  });

  it('renders bold that spans a line break inside a paragraph', () => {
    const { container } = render(<Markdown>{'The **token is\nrequired** here.'}</Markdown>);
    expect(container.querySelector('p strong')).toHaveTextContent('token is required');
    expect(container.textContent).not.toContain('**');
  });

  it('ends a list item at the next block start, not only at a blank line', () => {
    const { container } = render(<Markdown>{'- a\n  more a\n# Heading'}</Markdown>);
    expect(container.innerHTML).toBe('<ul><li>a\nmore a</li></ul><h1>Heading</h1>');
  });

  it('starts a paragraph on the line right after a heading', () => {
    const { container } = render(<Markdown>{'# Title\nbody'}</Markdown>);
    expect(container.innerHTML).toBe('<h1>Title</h1><p>body</p>');
  });

  it('keeps a paragraph line\'s leading indentation', () => {
    const { container } = render(<Markdown>{'  indented'}</Markdown>);
    expect(container.querySelector('p')?.textContent).toBe('  indented');
  });

  it('renders inline code spans inside a paragraph', () => {
    render(<Markdown>{'run `npm test` to check'}</Markdown>);
    expect(screen.getByText('npm test', { selector: 'code' })).toBeInTheDocument();
  });

  describe('GFM pipe tables', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('renders a pipe table as a real <table> with header and body cells, not literal pipe text', () => {
      const { container } = render(
        <Markdown>{'| Var | Why |\n| --- | --- |\n| FOO | because |\n| BAR | also |'}</Markdown>,
      );
      // Regression: before table support, this rendered as one paragraph containing the literal
      // `|` characters — asserting the real DOM shape (not just text content) catches that.
      const table = container.querySelector('table');
      expect(table).toBeInTheDocument();
      expect(screen.getAllByRole('columnheader').map((th) => th.textContent)).toEqual(['Var', 'Why']);
      const rows = screen.getAllByRole('row');
      expect(rows).toHaveLength(3); // header + 2 body rows
      expect(container.textContent).not.toContain('|');
    });

    it('applies GFM column alignment from the separator row', () => {
      const { container } = render(<Markdown>{'| L | C | R |\n| :-- | :-: | --: |\n| a | b | c |'}</Markdown>);
      const headers = container.querySelectorAll('th');
      expect(headers[0]).toHaveStyle({ textAlign: 'left' });
      expect(headers[1]).toHaveStyle({ textAlign: 'center' });
      expect(headers[2]).toHaveStyle({ textAlign: 'right' });
    });

    it('renders inline markup (bold) inside a table cell as real markup, not literal asterisks or a literal tag', () => {
      // Regression: the owner's screenshot showed `**Var**` inside a cell rendering as literal
      // text once the pipes themselves were fixed — cells must go through the same `renderInline`
      // pass every other block uses.
      render(<Markdown>{'| Var | Why |\n| --- | --- |\n| **FOO** | plain |'}</Markdown>);
      expect(screen.getByText('FOO', { selector: 'strong' })).toBeInTheDocument();
      expect(screen.queryByText('**FOO**')).not.toBeInTheDocument();
    });

    it('ends a preceding paragraph early when a table starts on the very next line with no blank-line separator', () => {
      render(<Markdown>{'a paragraph line\n| A | B |\n| --- | --- |\n| 1 | 2 |'}</Markdown>);
      expect(screen.getByText('a paragraph line')).toBeInTheDocument();
      expect(screen.getByRole('table')).toBeInTheDocument();
    });

    it('shows no "Expand table" affordance when the table fits its own box', () => {
      installFakeResizeObserver();
      render(<Markdown>{'| A | B |\n| --- | --- |\n| 1 | 2 |'}</Markdown>);
      expect(screen.queryByRole('button', { name: 'Expand table' })).not.toBeInTheDocument();
    });

    it('shows an "Expand table" button once the table overflows its own box, and opens/closes a full-size copy in a dialog', () => {
      const { trigger } = installFakeResizeObserver();
      const { container } = render(<Markdown>{'| A | B |\n| --- | --- |\n| 1 | 2 |'}</Markdown>);

      const wrap = container.querySelector('.jini-md-table-wrap')!;
      stubBoxWidth(wrap, { scrollWidth: 1600, clientWidth: 379 });
      act(() => trigger());

      const expandButton = screen.getByRole('button', { name: 'Expand table' });
      fireEvent.click(expandButton);

      const dialog = container.querySelector('dialog.jini-md-table-modal')!;
      expect(dialog.hasAttribute('open')).toBe(true);
      // Two live <table> copies while open: the (scroll-clipped) inline one plus the modal's.
      expect(container.querySelectorAll('table')).toHaveLength(2);

      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      expect(dialog.hasAttribute('open')).toBe(false);
      expect(container.querySelectorAll('table')).toHaveLength(1);
    });

    it('reads an indented row, an escaped pipe, and a pipe inside a code span as cell content', () => {
      const { container } = render(<Markdown>{'  | a \\| b | `x|y` |\n| --- | --- |'}</Markdown>);
      expect([...container.querySelectorAll('th')].map((th) => th.innerHTML)).toEqual(['a | b', '<code>x|y</code>']);
    });

    it('keeps a trailing cell that has no closing pipe', () => {
      const { container } = render(<Markdown>{'| a | b\n| --- | --- |'}</Markdown>);
      expect([...container.querySelectorAll('th')].map((th) => th.textContent)).toEqual(['a', 'b']);
    });

    it('treats a lone pipe header as one empty column', () => {
      const { container } = render(<Markdown>{'|\n| --- |'}</Markdown>);
      expect(container.innerHTML).toContain('<thead><tr><th></th></tr></thead>');
    });

    it('does not start a table when the second line is not an alignment row', () => {
      const { container } = render(<Markdown>{'a | b\n| x | y |'}</Markdown>);
      expect(container.querySelector('table')).toBeNull();
      expect(container.querySelector('p')?.textContent).toBe('a | b\n| x | y |');
    });

    it('does not start a table when the alignment line has no pipe', () => {
      const { container } = render(<Markdown>{'a | b\n---'}</Markdown>);
      expect(container.querySelector('table')).toBeNull();
      expect(container.querySelector('hr')).toBeInTheDocument();
    });

    it('ends the table body at a blank line and at a line with no pipe', () => {
      const { container } = render(<Markdown>{'| a |\n| - |\n| 1 |\n\n| b |\n| - |\n| 2 |\nafter'}</Markdown>);
      expect(container.querySelectorAll('table')).toHaveLength(2);
      expect(container.querySelector('p')?.textContent).toBe('after');
    });

    it('fills a body row that has fewer cells than the header with empty cells', () => {
      const { container } = render(<Markdown>{'| a | b |\n| --- | --- |\n| 1 |'}</Markdown>);
      expect([...container.querySelectorAll('td')].map((td) => td.textContent)).toEqual(['1', '']);
    });

    it('never shows "Expand table" when ResizeObserver is unavailable', () => {
      vi.stubGlobal('ResizeObserver', undefined);
      render(<Markdown>{'| A |\n| --- |'}</Markdown>);
      expect(screen.queryByRole('button', { name: 'Expand table' })).not.toBeInTheDocument();
    });

    function renderOverflowingTable() {
      const { trigger } = installFakeResizeObserver();
      const view = render(<Markdown>{'| A |\n| --- |'}</Markdown>);
      stubBoxWidth(view.container.querySelector('.jini-md-table-wrap')!, { scrollWidth: 900, clientWidth: 100 });
      act(() => trigger());
      fireEvent.click(screen.getByRole('button', { name: 'Expand table' }));
      return view.container.querySelector('dialog')!;
    }

    it('opens and closes the table dialog through showModal and close when the browser has them', () => {
      const showModal = vi.fn(function (this: HTMLDialogElement) { this.setAttribute('open', ''); });
      const close = vi.fn(function (this: HTMLDialogElement) { this.removeAttribute('open'); });
      Object.assign(HTMLDialogElement.prototype, { showModal, close });
      try {
        const dialog = renderOverflowingTable();
        expect(showModal).toHaveBeenCalledTimes(1);
        fireEvent.click(screen.getByRole('button', { name: 'Close' }));
        expect(close).toHaveBeenCalledTimes(1);
        expect(dialog.hasAttribute('open')).toBe(false);
      } finally {
        Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
        Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
      }
    });

    it('closes the table dialog on Escape (cancel)', () => {
      const dialog = renderOverflowingTable();
      fireEvent(dialog, new Event('cancel', { cancelable: true }));
      expect(dialog.hasAttribute('open')).toBe(false);
    });

    it('closes the table dialog on a backdrop click but not on a click inside it', () => {
      const dialog = renderOverflowingTable();
      fireEvent.click(dialog.querySelector('.jini-md-table-modal-body')!);
      expect(dialog.hasAttribute('open')).toBe(true);
      fireEvent.click(dialog);
      expect(dialog.hasAttribute('open')).toBe(false);
    });

    it('gives every table cell a floor width so content overflows its wrap instead of being crushed into vertical wrapping', () => {
      // Regression: '.jini-md-table' previously had no 'min-width' anywhere (table or cells), so
      // an auto-layout table always sized itself to fit '.jini-md-table-wrap' exactly — cell text
      // wrapped into an ever-taller column instead of the table ever exceeding its box, which is
      // why 'scrollWidth > clientWidth' (the check the tests above stub directly) could never
      // become true from real content: this asserts the actual stylesheet rule that makes it true.
      // jsdom has no layout engine (no real 'scrollWidth'/'clientWidth' from CSS), so this can only
      // assert the rule exists, not the resulting pixel geometry — that was verified separately in
      // a real browser (see this rule's own inline comment in styles.ts for the measured numbers).
      const cellRule = CHAT_PANE_STYLES.match(
        /\.jini-md-table th,\s*\n\.jini-md-table td \{([^}]*)\}/,
      )?.[1] ?? '';
      expect(cellRule).toMatch(/min-width:\s*\d+px/);
    });
  });

  describe('fenced code block copy button', () => {
    // jsdom does not implement the Clipboard API, so each test that exercises the primary
    // (secure-context) path installs its own `navigator.clipboard` stub and removes it afterward —
    // same convention MessageRow.test.tsx's own per-message copy tests use for the identical gap.
    afterEach(() => {
      Reflect.deleteProperty(navigator, 'clipboard');
      vi.restoreAllMocks();
    });

    it('renders a "Copy code" button on a fenced block', () => {
      render(<Markdown>{'```ts\nconst x = 1;\n```'}</Markdown>);
      expect(screen.getByRole('button', { name: 'Copy code' })).toHaveClass('jini-md-code-copy');
    });

    it('copies the fenced block’s exact raw source, not a DOM/innerText read', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      // Leading whitespace on the second line is the load-bearing part of this fixture: a
      // DOM/innerText-based copy is exactly the kind of thing that can silently collapse or
      // normalize that whitespace, where reading the parsed block body verbatim cannot.
      const source = 'function f() {\n  return 1;\n}';
      render(<Markdown>{'```js\n' + source + '\n```'}</Markdown>);

      await userEvent.click(screen.getByRole('button', { name: 'Copy code' }));
      expect(writeText).toHaveBeenCalledWith(source);
    });

    it('announces the copied state via icon swap and a polite live region, same pattern as the per-message copy button', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      render(<Markdown>{'```\nplain\n```'}</Markdown>);

      await userEvent.click(screen.getByRole('button', { name: 'Copy code' }));
      expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
      const status = screen.getByText('Copied to clipboard');
      expect(status).toHaveClass('jini-md-code-copy-status');
      expect(status).toHaveAttribute('aria-live', 'polite');
    });

    it('does not render a copy button for inline code spans, only fenced blocks', () => {
      render(<Markdown>{'run `npm test` to check'}</Markdown>);
      expect(screen.queryByRole('button', { name: 'Copy code' })).not.toBeInTheDocument();
    });
  });
});
