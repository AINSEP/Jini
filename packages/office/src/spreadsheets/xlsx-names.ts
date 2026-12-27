import type { Workbook, Worksheet } from 'exceljs';
import type { NamedRangeDeletion } from './delete-span.js';

type SpliceNames = (sheet: string, start: number, count: number, insert: number) => void;

// ExcelJS's own row and column splice code uses these methods, though its types omit them.
type DefinedNames = Workbook['definedNames'] & { spliceRows: SpliceNames; spliceColumns: SpliceNames };

function renameRange(range: string, renamed: ReadonlyMap<string, string>) {
  const separator = range.lastIndexOf('!');
  if (separator < 0) return range;
  const label = range.slice(0, separator);
  const original = label.startsWith("'") ? label.slice(1, -1).replaceAll("''", "'") : label;
  const name = renamed.get(original);
  return name === undefined ? range : `'${name.replaceAll("'", "''")}'!${range.slice(separator + 1)}`;
}

export function applyNamedRangeDeletions(
  { workbook, targets, sheets, ids }: {
    workbook: Workbook;
    targets: readonly (Worksheet | undefined)[];
    sheets: readonly { name: string }[];
    ids: ReadonlyMap<string | undefined, string>;
  },
  deletions: readonly NamedRangeDeletion[],
) {
  if (!deletions.length) return;
  const names = workbook.definedNames as DefinedNames;
  const byId = new Map(sheets.map(({ name }, index) => [ids.get(name), { name, original: targets[index]?.name }]));
  const renamed = new Map<string, string>();
  for (const { sheetId, axis, from, to } of deletions) {
    const target = byId.get(sheetId);
    // A tab created in the editor has no original names to move.
    if (!target?.original) continue;
    const splice = axis === 'row' ? names.spliceRows : names.spliceColumns;
    splice.call(names, target.original, from + 1, to - from + 1, 0);
    if (target.original !== target.name) renamed.set(target.original, target.name);
  }
  // ExcelJS indexes names by the template's old sheet names while replaying the deletions.
  if (renamed.size) names.model = names.model.map(entry => ({ ...entry, ranges: entry.ranges.map(range => renameRange(range, renamed)) }));
}
