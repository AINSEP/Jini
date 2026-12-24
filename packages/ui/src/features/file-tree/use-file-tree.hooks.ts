import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ancestorFolderPaths, buildFileTree, fileIconKind, fileTreeKeyAction, visibleFileRows } from './rules.js';

export interface FileTreeInput {
  /** Slash-separated file paths. Selection and open events use the original spelling. */
  readonly paths: readonly string[];
  readonly selectedPath: string | null;
  onOpen(required: { path: string }): void;
}

export interface FileTreeOptions {
  /** Sibling sorting defaults to English, with numbers ordered numerically. */
  readonly locale?: string | string[] | undefined;
}

/** Selection reveals ancestor folders unless the user explicitly toggled them. */
export function useFileTree({ paths, selectedPath, onOpen }: FileTreeInput, { locale }: FileTreeOptions = {}) {
  const nodes = useMemo(() => buildFileTree({ paths }, locale === undefined ? {} : { locale }), [paths, locale]);
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [focused, setFocused] = useState<string | null>(null);
  const focusRequest = useRef<{ tree: HTMLElement; key: string } | null>(null);
  const ancestors = new Set(selectedPath ? ancestorFolderPaths({ filePath: selectedPath }) : []);
  const isExpanded = ({ path }: { path: string }) => toggled.get(path) ?? ancestors.has(path);
  const rows = visibleFileRows({ nodes, isExpanded });
  const selectedKey = selectedPath === null ? null : `file:${selectedPath}`;
  const activeKey = [focused, selectedKey].find(key => rows.some(row => row.key === key)) ?? rows[0]?.key ?? null;

  // Move focus only after keyboard navigation. Search inside the originating tree, never by a path selector.
  useEffect(() => {
    const request = focusRequest.current;
    if (!request) return;
    // An effect still waiting from an earlier render can run before the key's own render: keep the request for that one.
    if (request.key !== activeKey && rows.some(row => row.key === request.key)) return;
    focusRequest.current = null;
    // The row vanished before it became active.
    if (request.key !== activeKey) return;
    const { tree } = request;
    // The tree's own root also answers inside a shadow root. Never pull focus back once it has moved elsewhere.
    const holder = (tree.getRootNode() as Document | ShadowRoot).activeElement;
    if (!tree.contains(holder) && holder !== tree.ownerDocument.body) return;
    tree.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]')?.focus();
  });

  const setExpanded = (path: string, expanded: boolean) => setToggled(current => new Map(current).set(path, expanded));
  return {
    rows: rows.map(({ node, key, depth, setSize, posInSet }) => {
      const { path, name, kind } = node;
      const expanded = kind === 'folder' ? isExpanded({ path }) : undefined;
      return {
        key, path, name, kind, depth: depth + 1, setSize, posInSet, expanded,
        selected: kind === 'file' ? path === selectedPath : undefined,
        tabIndex: key === activeKey ? 0 : -1,
        icon: kind === 'folder' ? 'folder' as const : fileIconKind({ fileName: name }),
        onClick() {
          setFocused(key);
          if (kind === 'folder') setExpanded(path, !expanded);
          else onOpen({ path });
        },
        onFocus() { setFocused(key); },
      };
    }),
    onKeyDown(event: KeyboardEvent<HTMLElement>) {
      if (activeKey === null) return;
      const action = fileTreeKeyAction({ rows, currentKey: activeKey, key: event.key, isExpanded });
      if (!action.focus && !action.setExpanded && !action.open) return;
      event.preventDefault();
      if (action.setExpanded) setExpanded(action.setExpanded.path, action.setExpanded.expanded);
      if (action.open) onOpen({ path: action.open });
      if (action.focus) {
        setFocused(action.focus);
        // A key that stays on its row has nothing to move, and may cause no render to consume a request.
        if (action.focus !== activeKey) focusRequest.current = { tree: event.currentTarget, key: action.focus };
      }
    },
  };
}

export type FileTreeController = ReturnType<typeof useFileTree>;
