import { describe, expect, it } from 'vitest';
import { selectProcessTree } from '../../memory-growth.js';

describe('selectProcessTree', () => {
  it('selects breadth-first with sibling order from the snapshot', () => {
    const root = { pid: 10, ppid: 0 };
    const first = { pid: 12, ppid: 10 };
    const second = { pid: 11, ppid: 10 };
    const grandchild = { pid: 13, ppid: 12 };
    const unrelated = { pid: 20, ppid: 0 };
    expect(selectProcessTree({
      rows: [grandchild, first, unrelated, second, root], rootPid: 10,
    })).toEqual([root, first, second, grandchild]);
    expect(selectProcessTree({
      rows: [grandchild, second, root, first, unrelated], rootPid: 10,
    })).toEqual([root, second, first, grandchild]);
  });

  it('visits a cycle through the root only once', () => {
    const root = { pid: 1, ppid: 3 };
    const child = { pid: 2, ppid: 1 };
    const grandchild = { pid: 3, ppid: 2 };
    expect(selectProcessTree({ rows: [grandchild, child, root], rootPid: 1 }))
      .toEqual([root, child, grandchild]);
    const selfParent = { pid: 4, ppid: 4 };
    expect(selectProcessTree({ rows: [selfParent], rootPid: 4 })).toEqual([selfParent]);
  });

  it('uses the first valid row for a PID even if a later row is reachable', () => {
    const root = { pid: 1, ppid: 0 };
    const child = { pid: 2, ppid: 1, rssBytes: 123 };
    expect(selectProcessTree({
      rows: [
        root, child, { pid: 2, ppid: 1, rssBytes: 456 },
        { pid: 3, ppid: 9 }, { pid: 3, ppid: 1 }, { pid: 4, ppid: 3 },
      ],
      rootPid: 1,
    })).toStrictEqual([root, child]);
  });

  it('ignores invalid process IDs and their descendants', () => {
    const root = { pid: 1, ppid: 0 };
    const rows = [root, ...[0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]
      .map(pid => ({ pid, ppid: 1 })), { pid: 2, ppid: -1 }];
    expect(selectProcessTree({ rows, rootPid: 1 })).toEqual([root]);
    expect(selectProcessTree({ rows, rootPid: 0 })).toEqual([]);
  });

  it('returns an empty selection if the root is absent or excluded', () => {
    const rows = [{ pid: 2, ppid: 1 }, { pid: 3, ppid: 2 }];
    expect(selectProcessTree({ rows, rootPid: 1 })).toEqual([]);
    expect(selectProcessTree({ rows, rootPid: 2 }, { excludePids: [2] })).toEqual([]);
  });

  it('prunes the sampler and every other excluded subtree', () => {
    const root = { pid: 1, ppid: 0 };
    const kept = { pid: 3, ppid: 1 };
    const rows = [
      { pid: 4, ppid: 2 }, { pid: 5, ppid: 4 }, { pid: 2, ppid: 1 },
      { pid: 6, ppid: 3 }, { pid: 7, ppid: 6 }, kept, root,
    ];
    expect(selectProcessTree({ rows, rootPid: 1 }, { excludePids: [2, 6] }))
      .toEqual([root, kept]);
  });

  it('returns the original rows with RSS and generic payload intact', () => {
    const root = Object.freeze({ pid: 1, ppid: 0, rssBytes: 1_234_567, role: 'host' });
    const child = Object.freeze({ pid: 2, ppid: 1, rssBytes: 9_876_543, role: 'worker' });
    const selected = selectProcessTree({ rows: Object.freeze([child, root]), rootPid: 1 });
    expect(selected.map(row => [row.rssBytes, row.role]))
      .toEqual([[1_234_567, 'host'], [9_876_543, 'worker']]);
    expect(selected[0]).toBe(root);
    expect(selected[1]).toBe(child);
  });

  it('indexes a large reversed tree with one parent lookup per row', () => {
    const size = 20_000;
    let parentReads = 0;
    const rows = Array.from({ length: size }, (_, index) => {
      const pid = size - index;
      return { pid, get ppid() { parentReads++; return Math.floor(pid / 2); } };
    });
    const selected = selectProcessTree({ rows, rootPid: 1 });
    expect(selected).toHaveLength(size);
    expect(new Set(selected.map(row => row.pid)).size).toBe(size);
    expect(selected.slice(0, 7).map(row => row.pid)).toEqual([1, 3, 2, 7, 6, 5, 4]);
    expect(parentReads).toBe(size);
  });
});
