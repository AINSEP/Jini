import { act, fireEvent, render, screen, within } from '@testing-library/react';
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
