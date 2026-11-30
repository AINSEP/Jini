import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ToolCard } from '../ToolCard.js';

describe('tool targets for batches across CLIs', () => {
  it.each([0, 4000])('distinguishes a batched theme read at offset %s, including after reload', offset => {
    const use = { kind: 'tool_use' as const, id: `batch-${offset}`, name: 'theme_read_file',
      input: { items: [{ themeId: 'cafe', path: 'css/theme.css', offset, limit: 4000 }] } };
    const expected = `Tool call · Theme Read File css/theme.css (offset ${offset}, limit 4000)`;
    const view = render(<ToolCard use={use} runSucceeded />);
    expect(screen.getByRole('button', { name: expected })).toBeInTheDocument();
    view.unmount();
    render(<ToolCard use={JSON.parse(JSON.stringify(use))} runSucceeded />);
    expect(screen.getByRole('button', { name: expected })).toBeInTheDocument();
  });

  it.each(['envelope', 'array'])('keeps the first member read window before the remaining count for a %s batch', shape => {
    const items = [
      { path: 'index.html', offset: 4000, limit: 2000 },
      { path: 'about.html', offset: 0, limit: 1000 },
    ];
    render(<ToolCard use={{ kind: 'tool_use', id: shape, name: 'theme_read_file',
      input: shape === 'array' ? items : { items } }} runSucceeded />);
    expect(screen.getByRole('button', {
      name: 'Tool call · Theme Read File index.html (offset 4000, limit 2000) +1',
    })).toBeInTheDocument();
  });

  it('shows a batched read limit even when the member has no offset', () => {
    render(<ToolCard use={{ kind: 'tool_use', id: 'batch-limit', name: 'theme_read_file',
      input: { items: [{ path: 'index.html', limit: 5 }] } }} runSucceeded />);
    expect(screen.getByRole('button', {
      name: 'Tool call · Theme Read File index.html (limit 5)',
    })).toBeInTheDocument();
  });

  it.each(['theme_read_file', 'content_post_create', 'custom_batch'])('summarizes %s by the first target and remaining count', name => {
    render(<ToolCard use={{ kind: 'tool_use', id: name, name,
      input: { items: [{ path: 'index.html' }, { path: 'about.html' }, { path: 'contact.html' }] } }} runSucceeded />);
    expect(screen.getByRole('button', { name: /index.html \+2$/ })).toBeInTheDocument();
  });

  it.each([
    { records: [{ title: 'First' }, { title: 'Second' }] },
    [{ title: 'First' }, { title: 'Second' }],
  ])('supports named arrays and direct arrays: %j', input => {
    render(<ToolCard use={{ kind: 'tool_use', id: 'batch', name: 'batch', input }} runSucceeded />);
    expect(screen.getByRole('button', { name: /First \+1$/ })).toBeInTheDocument();
  });

  it('shows a count when no batch member carries a readable target', () => {
    render(<ToolCard use={{ kind: 'tool_use', id: 'batch', name: 'batch', input: { items: [{}, {}, {}] } }} runSucceeded />);
    expect(screen.getByRole('button', { name: /3 items$/ })).toBeInTheDocument();
  });

  it('keeps empty batches and normal calls readable without descending into document bodies', () => {
    render(<ToolCard use={{ kind: 'tool_use', id: 'normal', name: 'custom_batch',
      input: { title: 'Normal', items: [], body: { content: [{ title: 'nested' }] } } }} runSucceeded />);
    expect(screen.getByRole('button', { name: /Normal$/ })).toBeInTheDocument();
  });

  it('lets the record name a single-record result returned win over an incidental array argument', () => {
    render(<ToolCard use={{ kind: 'tool_use', id: 'tagged', name: 'content_post_update',
      input: { id: '30127d31-0000-4000-8000-000000000000', tags: ['hero', 'dark'] } }}
      result={{ kind: 'tool_result', toolUseId: 'tagged', content: '{"post":{"title":"Spring Menu"}}', isError: false }} runSucceeded />);
    expect(screen.getByRole('button', { name: /Spring Menu$/ })).toBeInTheDocument();
  });
});


it.each([0, 10, 65536])('distinguishes collapsed file reads at offset %s', offset => {
  render(<ToolCard use={{ kind: 'tool_use', id: `read-${offset}`, name: 'Read', input: { file_path: '/site/index.html', offset } }} runSucceeded />);
  expect(screen.getByRole('button').textContent).toContain(`index.html (offset ${offset})`);
});

it('distinguishes generic theme reads with the full path and offset', () => {
  render(<ToolCard use={{ kind: 'tool_use', id: 'theme-read', name: 'theme_read_file', input: { path: 'templates/index.html', offset: 42 } }} runSucceeded />);
  expect(screen.getByRole('button').textContent).toContain('templates/index.html (offset 42)');
});


it('keeps an opaque-looking file basename visible in specialized read cards', () => {
  render(<ToolCard use={{ kind: 'tool_use', id: 'hash-file', name: 'Read', input: { file_path: '/site/0123456789abcdef', offset: 10 } }} runSucceeded />);
  expect(screen.getByRole('button').textContent).toContain('0123456789abcdef (offset 10)');
});


it.each([NaN, -1, 1.5, Infinity, '10', null])('ignores invalid read offset %s in the collapsed target', offset => {
  render(<ToolCard use={{ kind: 'tool_use', id: 'invalid-offset', name: 'Read', input: { file_path: '/site/index.html', offset } }} runSucceeded />);
  expect(screen.getByRole('button').textContent).toBe('Readindex.html');
});

it('shows the read limit in a generic tool row and in the dedicated Read card', () => {
  render(<ToolCard use={{ kind: 'tool_use', id: 'limit-generic', name: 'theme_read_file', input: { path: 'templates/index.html', limit: 5 } }} runSucceeded />);
  expect(screen.getByRole('button').textContent).toContain('templates/index.html (limit 5)');
  render(<ToolCard use={{ kind: 'tool_use', id: 'limit-read', name: 'Read', input: { file_path: '/site/index.html', offset: 10, limit: 20 } }} runSucceeded />);
  expect(screen.getAllByRole('button').at(-1)!.textContent).toContain('index.html (offset 10, limit 20)');
});

it.each([NaN, -1, 1.5, Infinity, '10', null])('ignores invalid read limit %s in the collapsed target', limit => {
  render(<ToolCard use={{ kind: 'tool_use', id: 'invalid-limit', name: 'Read', input: { file_path: '/site/index.html', limit } }} runSucceeded />);
  expect(screen.getByRole('button').textContent).toBe('Readindex.html');
});
