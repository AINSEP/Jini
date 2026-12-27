import type { ICellData, IStyleData, IWorkbookData, IWorksheetData } from '@univerjs/core';

type Grid = Partial<IWorkbookData>;
type Style = ICellData['s'];

/** Key order depends on the sequence of the formatting commands, even for identical styles. */
function styleKey(style: IStyleData) {
  return JSON.stringify(style, (_key, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([first], [second]) => first.localeCompare(second)));
  });
}

function styleReferences(styles: NonNullable<Grid['styles']>) {
  const ids = new Map<string, string>();
  const aliases = new Map<string, string>();
  for (const [id, style] of Object.entries(styles)) {
    if (style == null) continue;
    const key = styleKey(style);
    const first = ids.get(key);
    if (first === undefined) ids.set(key, id);
    else aliases.set(id, first);
  }
  let next = 0;
  const intern = (style: Style): Style => {
    if (typeof style === 'string') return aliases.get(style) ?? style;
    if (!style) return style;
    const key = styleKey(style);
    const existing = ids.get(key);
    if (existing !== undefined) return existing;
    // Keep imported ids intact and avoid taking an id supplied by the engine.
    while (Object.hasOwn(styles, 'cell-' + next)) next++;
    const id = 'cell-' + next++;
    styles[id] = style;
    ids.set(key, id);
    return id;
  };
  return { aliases, intern };
}

function rewriteStyle<T, K extends keyof T>(entry: T, key: K, intern: (style: T[K]) => T[K]) {
  if (entry[key] !== undefined) entry[key] = intern(entry[key]);
}

function rewriteTab(tab: Partial<IWorksheetData>, intern: (style: Style) => Style) {
  rewriteStyle(tab, 'defaultStyle', intern);
  for (const axis of [tab.rowData, tab.columnData]) {
    for (const entry of Object.values(axis ?? {})) rewriteStyle(entry, 's', intern);
  }
  for (const row of Object.values(tab.cellData ?? {})) {
    for (const cell of Object.values<ICellData>(row)) {
      if (cell?.s !== undefined) cell.s = intern(cell.s);
    }
  }
}

/** Compact a detached snapshot before storage. Repoint all layout style references before dropping aliases. */
export function compactGridStyles(grid: Grid) {
  const styles = (grid.styles ??= {});
  const { aliases, intern } = styleReferences(styles);
  rewriteStyle(grid, 'defaultStyle', intern);
  for (const tab of Object.values(grid.sheets ?? {})) rewriteTab(tab, intern);
  for (const id of aliases.keys()) delete styles[id];
  return grid;
}
