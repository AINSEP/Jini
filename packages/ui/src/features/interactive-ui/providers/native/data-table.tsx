import {
  type DataTableColumn, getNumericColumnKeys, numericColumnFractionDigits, tableCellDisplay, tableTotalsCells,
} from '../../table-data.js';
import { clickableRowProps, type DataTableRowClick } from '../../table-row-activation.js';
import { tableCellProps, useDataTableStylesRef } from '../../table-cell.js';

export interface DataTableProps {
  readonly columns: readonly DataTableColumn[];
  readonly rows: readonly Record<string, unknown>[];
  /** Optional totals row keyed like `rows`, drawn bold and pinned under the body. The first
   * column reads "Total" when the record leaves it empty. */
  readonly totals?: Readonly<Record<string, unknown>> | undefined;
  /** Host-wired, not part of the agent-facing wire schema — see data-table.manifest.ts. */
  readonly onRowClick?: DataTableRowClick;
  /** Host-internal hook seam for tests; not part of the A2UI wire schema. Defaults to the real hook. */
  readonly useDataTableStylesRefHook?: typeof useDataTableStylesRef;
}

export function DataTable({
  columns, rows, totals, onRowClick, useDataTableStylesRefHook = useDataTableStylesRef,
}: DataTableProps) {
  const numericKeys = getNumericColumnKeys({ columns, rows });
  const fractionDigits = numericColumnFractionDigits({ columns, rows, totals, numericKeys });
  const stylesRef = useDataTableStylesRefHook();
  return (
    <div ref={stylesRef} className="jini-ui-data-table-frame" data-table-provider="native">
      <div className="jini-ui-data-table-scroll">
        <table className="jini-ui-data-table">
          <thead>
            <tr>
              {columns.map((column) => (
                <th key={column.key} scope="col" data-numeric={numericKeys.has(column.key)}>{column.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && <tr><td className="jini-ui-data-table-empty" colSpan={columns.length}>No results.</td></tr>}
            {rows.map((row, index) => (
              <tr
                key={index}
                {...clickableRowProps({ row, index }, { onRowClick })}
              >
                {columns.map((column) => {
                  const numeric = numericKeys.has(column.key);
                  return <td key={column.key} {...tableCellProps({ display: tableCellDisplay({ value: row[column.key], numeric, fractionDigits: fractionDigits.get(column.key) }), numeric })} />;
                })}
              </tr>
            ))}
          </tbody>
          {totals && (
            <tfoot>
              <tr className="jini-ui-data-table-totals">
                {tableTotalsCells({ columns, totals, numericKeys, fractionDigits }).map(({ key, numeric, ...display }, index) => index === 0
                  ? <th key={key} scope="row" {...tableCellProps({ display, numeric })} />
                  : <td key={key} {...tableCellProps({ display, numeric })} />)}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}
