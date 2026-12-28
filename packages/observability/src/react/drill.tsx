/** @file A table that opens one of its rows in place of itself, with a way back. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useWantedRow, type Findable } from './open-row.js';

export function Drill<Row>({ list, detail, find, scope, useWantedRowHook = useWantedRow }: {
  list: (open: (row: Row) => void) => ReactNode;
  detail: (row: Row, close: () => void, active: boolean) => ReactNode;
  /** Given, another block can ask for one of the rows to be opened. */
  find?: Findable<Row>;
  /** Changing the scope clears a selection before its old row can render. */
  scope?: unknown;
  useWantedRowHook?: typeof useWantedRow | undefined;
}) {
  const [opened, setOpened] = useState<{ readonly row: Row; readonly scope: unknown; readonly activeBasis?: readonly Row[] | undefined }>();
  if (opened !== undefined && opened.scope !== scope) setOpened(undefined);
  // The table stays mounted while hidden, so it keeps its order, and focus goes back where it was.
  const returnTo = useRef<HTMLElement | null>(null);
  useEffect(() => { if (opened === undefined) returnTo.current?.focus(); }, [opened]);
  const open = (row: Row, activeBasis?: readonly Row[]) => {
    returnTo.current = document.activeElement as HTMLElement | null;
    setOpened({ row, scope, activeBasis });
  };
  useWantedRowHook(find === undefined ? undefined : { ...find, scope }, open);
  // A new answer from the owning list supersedes the row that opened from the overview.
  const active = opened?.activeBasis !== undefined && opened.activeBasis === find?.rows;
  return (
    <>
      <div hidden={opened !== undefined}>{list(open)}</div>
      {opened === undefined ? null : detail(opened.row, () => setOpened(undefined), active)}
    </>
  );
}

/** One opened row: the way back takes focus, so a keyboard user lands where the list was. */
export function DetailView({ back, title, raw, note = null, close, translate, children }: {
  back: string;
  title: string;
  /** The recorded text behind a reworded title. */
  raw?: string | undefined;
  note?: string | null;
  close: () => void;
  translate: (key: string) => string;
  children: ReactNode;
}) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => { button.current?.focus(); }, []);
  return (
    <section className="jini-obs-occurrences">
      <button ref={button} type="button" className="jini-obs-button" onClick={close}>{translate(back)}</button>
      <h3 className="jini-obs-heading" title={raw}>{title}</h3>
      {note === null ? null : <p className="jini-obs-note">{note}</p>}
      {children}
    </section>
  );
}


/** An open row may be gone after a refresh in the same scope. */
export function UnavailableDetail({ title, close, translate, loading }: {
  title: string; close: () => void; translate: (key: string) => string; loading: boolean;
}) {
  return (
    <DetailView back="Back to the list" title={title} close={close} translate={translate}>
      <p className="jini-obs-empty" role="status">{translate(loading ? 'Loading' : 'This row is unavailable for the current selection.')}</p>
    </DetailView>
  );
}
