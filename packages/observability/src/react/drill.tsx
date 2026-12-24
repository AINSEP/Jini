/** @file A table that opens one of its rows in place of itself, with a way back. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useWantedRow, type Findable } from './open-row.js';

export function Drill<Row>({ list, detail, find, useWantedRowHook = useWantedRow }: {
  list: (open: (row: Row) => void) => ReactNode;
  detail: (row: Row, close: () => void) => ReactNode;
  /** Given, another block can ask for one of the rows to be opened. */
  find?: Findable<Row>;
  useWantedRowHook?: typeof useWantedRow | undefined;
}) {
  const [opened, setOpened] = useState<{ readonly row: Row }>();
  // The table stays mounted while hidden, so it keeps its order, and focus goes back where it was.
  const returnTo = useRef<HTMLElement | null>(null);
  useEffect(() => { if (opened === undefined) returnTo.current?.focus(); }, [opened]);
  const open = (row: Row) => {
    returnTo.current = document.activeElement as HTMLElement | null;
    setOpened({ row });
  };
  useWantedRowHook(find, open);
  return (
    <>
      <div hidden={opened !== undefined}>{list(open)}</div>
      {opened === undefined ? null : detail(opened.row, () => setOpened(undefined))}
    </>
  );
}

/** One opened row: the way back takes focus, so a keyboard user lands where the list was. */
export function DetailView({ back, title, note = null, close, translate, children }: {
  back: string;
  title: string;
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
      <h3 className="jini-obs-heading">{title}</h3>
      {note === null ? null : <p className="jini-obs-note">{note}</p>}
      {children}
    </section>
  );
}
