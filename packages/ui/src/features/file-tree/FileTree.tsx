import { RemixIcon } from '../../react/components/RemixIcon.js';
import type { FileIconKind } from './rules.js';
import type { FileTreeController, FileTreeInput, FileTreeOptions, useFileTree } from './use-file-tree.hooks.js';

export interface FileTreeItem {
  readonly kind: 'folder' | 'file';
  readonly path: string;
}

export interface FileTreeProps extends FileTreeInput, FileTreeOptions {
  /** Accessible name for this tree. */
  readonly label: string;
  readonly hooks: { useFileTree: typeof useFileTree };
  /** Host metadata aligned with the visible rows, so hosts can allocate unique handles in one pass. */
  readonly rowAttributes?: (required: { rows: readonly FileTreeItem[] }) => readonly Readonly<Record<`data-${string}`, string | undefined>>[];
}

const glyphs: Readonly<Record<FileIconKind, string>> = {
  json: 'braces-line', markdown: 'markdown-line', javascript: 'javascript-line', typescript: 'code-s-slash-line',
  config: 'settings-3-line', html: 'html5-line', css: 'css3-line', image: 'image-line', shell: 'terminal-box-line',
  text: 'file-text-line', file: 'file-line',
};

function RowIcon({ row }: { row: FileTreeController['rows'][number] }) {
  if (row.icon === 'folder') return <>
    <RemixIcon name={row.expanded ? 'arrow-down-s-line' : 'arrow-right-s-line'} size={16} className="jini-ui-file-tree__toggle" />
    <RemixIcon name={row.expanded ? 'folder-open-line' : 'folder-line'} className="jini-ui-file-tree__icon is-folder" />
  </>;
  return <>
    <span className="jini-ui-file-tree__toggle" aria-hidden />
    <RemixIcon name={glyphs[row.icon]} className={`jini-ui-file-tree__icon is-${row.icon}`} />
  </>;
}

/** A single-select ARIA tree with one tab stop. Import @jini-ai/ui/styles/file-tree.css for the default theme. */
export function FileTree({ label, hooks, paths, selectedPath, onOpen, locale, rowAttributes }: FileTreeProps) {
  const tree = hooks.useFileTree({ paths, selectedPath, onOpen }, { locale });
  const attrs = rowAttributes?.({ rows: tree.rows });
  return <div role="tree" aria-label={label} className="jini-ui-file-tree" onKeyDown={tree.onKeyDown}>
    {tree.rows.map((row, index) => (
      <div {...attrs?.[index]} key={row.key} role="treeitem" aria-label={row.name}
        aria-level={row.depth} aria-setsize={row.setSize} aria-posinset={row.posInSet}
        aria-expanded={row.expanded} aria-selected={row.selected} tabIndex={row.tabIndex}
        title={row.path} data-tree-path={row.path} className="jini-ui-file-tree__row"
        onClick={row.onClick} onFocus={row.onFocus}>
        <span className="jini-ui-file-tree__indent" style={{ width: `calc(${row.depth - 1} * var(--jini-ui-file-tree-indent, 1rem))` }} aria-hidden />
        <RowIcon row={row} />
        <span className="jini-ui-file-tree__label">{row.name}</span>
      </div>
    ))}
  </div>;
}
