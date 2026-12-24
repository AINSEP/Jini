import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { FileTree, useFileTree } from '../index.js';

const paths = ['src/utils/a.ts', 'README.md', 'src/view/a.ts'];
const item = (name: string) => screen.getByRole('treeitem', { name });
const options = { paths, label: 'Source', hooks: { useFileTree }, selectedPath: null, onOpen: vi.fn() };

describe('FileTree', () => {
  it('reveals the selected file, with ancestor guides, position and exact path tooltips, without taking focus', () => {
    render(<FileTree {...options} selectedPath="src/view/a.ts" />);
    const tree = screen.getByRole('tree', { name: 'Source' });
    expect(within(tree).getAllByRole('treeitem').map(row => row.title)).toEqual(['README.md', 'src', 'src/utils', 'src/view', 'src/view/a.ts']);
    expect(item('view')).toHaveAttribute('aria-expanded', 'true');
    expect(item('view')).toHaveAttribute('aria-posinset', '2');
    expect(item('view')).toHaveAttribute('aria-setsize', '2');
    expect(item('view').querySelector('.ri-folder-open-line')).toHaveAttribute('aria-hidden', 'true');
    expect(item('utils').querySelector('.ri-folder-line')).toHaveAttribute('aria-hidden', 'true');
    const file = item('a.ts');
    expect(file).toHaveAttribute('aria-level', '3');
    expect(file).toHaveAttribute('aria-selected', 'true');
    expect(file).not.toHaveAttribute('aria-expanded');
    expect(file.querySelector('.ri-code-s-slash-line')).toHaveAttribute('aria-hidden', 'true');
    expect(file.tabIndex).toBe(0);
    expect(file).not.toHaveFocus();
    expect(item('src')).not.toHaveAttribute('aria-selected');
  });

  it('toggles only the clicked folder, preserving explicit collapse across rerenders and opening by full path', () => {
    const onOpen = vi.fn();
    const props = { ...options, onOpen, selectedPath: 'src/view/a.ts' };
    const { rerender } = render(<FileTree {...props} />);
    fireEvent.click(item('view'));
    rerender(<FileTree {...props} paths={[...paths]} />);
    expect(item('view')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTitle('src/view/a.ts')).toBeNull();
    fireEvent.click(item('utils'));
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(item('a.ts'));
    expect(onOpen).toHaveBeenCalledExactlyOnceWith({ path: 'src/utils/a.ts' });
    expect(item('a.ts')).toHaveAttribute('tabindex', '0');
  });

  it('moves real focus through visible nodes and keeps one tab stop, leaving unrelated keys alone', () => {
    const onOpen = vi.fn();
    render(<FileTree {...options} onOpen={onOpen} />);
    const press = (key: string, name: string) => {
      expect(fireEvent.keyDown(document.activeElement!, { key })).toBe(false);
      expect(item(name)).toHaveFocus();
      expect(screen.getAllByRole('treeitem').filter(node => node.tabIndex === 0)).toEqual([item(name)]);
    };
    act(() => item('README.md').focus());
    expect(fireEvent.keyDown(item('README.md'), { key: 'Tab' })).toBe(true);
    press('ArrowDown', 'src');
    press('ArrowRight', 'src');
    press('ArrowRight', 'utils');
    press(' ', 'utils');
    press('ArrowDown', 'a.ts');
    press('Enter', 'a.ts');
    expect(onOpen).toHaveBeenCalledExactlyOnceWith({ path: 'src/utils/a.ts' });
    press('ArrowLeft', 'utils');
    press('ArrowLeft', 'utils');
    expect(item('utils')).toHaveAttribute('aria-expanded', 'false');
    press('End', 'view');
    press('ArrowUp', 'utils');
    press('Home', 'README.md');
    press(' ', 'README.md');
    expect(onOpen.mock.calls).toEqual([[{ path: 'src/utils/a.ts' }], [{ path: 'README.md' }]]);
  });

  it('moves focus for a key pressed while an earlier parent render still has a pending effect', () => {
    // A layout effect runs after the refresh has committed and before that commit's passive effects.
    function Host({ list, onCommit }: { list: string[]; onCommit?: () => void }) {
      useLayoutEffect(() => { onCommit?.(); });
      return <FileTree {...options} paths={list} />;
    }
    const { rerender } = render(<Host list={['a.md', 'b.md']} />);
    act(() => item('a.md').focus());
    rerender(<Host list={['a.md', 'b.md', 'c.md']} onCommit={() => {
      item('a.md').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    }} />);
    expect(item('b.md')).toHaveAttribute('tabindex', '0');
    expect(item('b.md')).toHaveFocus();
  });

  it('drops the focus request when its row vanishes, so the row cannot take focus on its return', () => {
    const all = ['a.md', 'b.md', 'c.md'];
    const { rerender } = render(<FileTree {...options} paths={all} />);
    act(() => item('a.md').focus());
    act(() => {
      fireEvent.keyDown(item('a.md'), { key: 'ArrowDown' });
      rerender(<FileTree {...options} paths={['a.md', 'c.md']} />);
    });
    expect(item('a.md')).toHaveFocus();
    rerender(<FileTree {...options} paths={all} />);
    expect(item('b.md')).toHaveAttribute('tabindex', '0');
    expect(item('a.md')).toHaveFocus();
  });

  it('does not take focus back when it has left the tree before the key is rendered', () => {
    render(<><FileTree {...options} paths={['a.md', 'b.md']} /><button type="button">Outside</button></>);
    const outside = screen.getByRole('button', { name: 'Outside' });
    act(() => item('a.md').focus());
    act(() => {
      fireEvent.keyDown(item('a.md'), { key: 'ArrowDown' });
      outside.focus();
    });
    expect(item('b.md')).toHaveAttribute('tabindex', '0');
    expect(outside).toHaveFocus();
  });

  it('keeps a file and folder named alike distinct for keyboard navigation', () => {
    const onOpen = vi.fn();
    render(<FileTree {...options} paths={['entry', 'entry/index.ts']} onOpen={onOpen} />);
    const [file, folder] = screen.getAllByRole('treeitem', { name: 'entry' });
    expect([file!.tabIndex, folder!.tabIndex]).toEqual([0, -1]);
    fireEvent.keyDown(file!, { key: 'ArrowDown' });
    expect(folder).toHaveFocus();
    fireEvent.keyDown(folder!, { key: 'Enter' });
    expect(item('index.ts')).toHaveAttribute('title', 'entry/index.ts');
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.keyDown(folder!, { key: 'ArrowRight' });
    expect(item('index.ts')).toHaveFocus();
    fireEvent.keyDown(item('index.ts'), { key: 'ArrowLeft' });
    expect(folder).toHaveFocus();
  });

  it('recovers a tab stop after removal, honors the host locale and ignores keys when empty', () => {
    const { rerender } = render(<FileTree {...options} />);
    fireEvent.click(item('src'));
    rerender(<FileTree {...options} paths={['ä.md', 'z.md']} locale="sv" />);
    expect(screen.getAllByRole('treeitem').map(node => [node.title, node.tabIndex])).toEqual([['z.md', 0], ['ä.md', -1]]);
    rerender(<FileTree {...options} paths={[]} />);
    expect(screen.queryAllByRole('treeitem')).toHaveLength(0);
    expect(fireEvent.keyDown(screen.getByRole('tree'), { key: 'ArrowUp' })).toBe(true);
  });
});
