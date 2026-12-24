/** @file One block asks for a row of another tab to be opened; that tab's list takes the request up
 * once its rows are read. The page holds the request. */
import { createContext, useContext, useEffect, useMemo, useState } from 'react';

export interface WantedRow {
  /** The address of the tab the list is on. */
  readonly list: string;
  readonly key: string;
  /** The active read may have found the row outside the destination's ordinary ranking. */
  readonly active?: { readonly scope: unknown; readonly row: unknown };
}

export interface RowRequest {
  readonly wanted?: WantedRow | undefined;
  readonly want: (row: WantedRow) => void;
  readonly done: () => void;
}

export const RowRequestContext = createContext<RowRequest>({ want: () => {}, done: () => {} });

export function useRowRequest(): RowRequest {
  const [wanted, setWanted] = useState<WantedRow>();
  return useMemo(() => ({ wanted, want: setWanted, done: () => setWanted(undefined) }), [wanted]);
}

/** How a list finds a wanted row among its own. */
export interface Findable<Row> {
  readonly list: string;
  /** Absent while they are being read. */
  readonly rows: readonly Row[] | undefined;
  readonly keyOf: (row: Row) => string;
  readonly scope?: unknown;
}

/** Opens the requested row once, using an active read from the same scope if the ranking omitted it. */
export function useWantedRow<Row>(find: Findable<Row> | undefined, open: (row: Row, activeBasis?: readonly Row[]) => void): void {
  const { wanted, done } = useContext(RowRequestContext);
  useEffect(() => {
    if (find?.rows === undefined || wanted?.list !== find.list) return;
    done();
    // A matching key in a different range does not make an earlier active request current.
    if (wanted.active !== undefined && wanted.active.scope !== find.scope) return;
    const row = find.rows.find(candidate => find.keyOf(candidate) === wanted.key);
    if (row !== undefined) open(row);
    else if (wanted.active !== undefined) {
      // Both sides use the same list address. The active reader uses that list's row contract.
      open(wanted.active.row as Row, find.rows);
    }
  }, [wanted, find?.rows]);
}
