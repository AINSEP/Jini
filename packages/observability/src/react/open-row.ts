/** @file One block asks for a row of another tab to be opened; that tab's list takes the request up
 * once its rows are read. The page holds the request. */
import { createContext, useContext, useEffect, useMemo, useState } from 'react';

export interface WantedRow {
  /** The address of the tab the list is on. */
  readonly list: string;
  readonly key: string;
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
}

/** Opens the row asked for, once. A row the list does not hold leaves the list as it is. */
export function useWantedRow<Row>(find: Findable<Row> | undefined, open: (row: Row) => void): void {
  const { wanted, done } = useContext(RowRequestContext);
  useEffect(() => {
    if (find?.rows === undefined || wanted?.list !== find.list) return;
    const row = find.rows.find(candidate => find.keyOf(candidate) === wanted.key);
    done();
    if (row !== undefined) open(row);
  }, [wanted, find?.rows]);
}
