/** @file A table that opens one of its rows in place of itself, with a way back. */
import { useEffect, useRef, useState, type ReactNode } from 'react';

export function Drill<Row>({ list, detail }: {
  list: (open: (row: Row) => void) => ReactNode;
  detail: (row: Row, close: () => void) => ReactNode;
}) {
  const [opened, setOpened] = useState<{ readonly row: Row }>();
  // The table stays mounted while hidden, so it keeps its order, and focus goes back where it was.
  const returnTo = useRef<HTMLElement | null>(null);
  useEffect(() => { if (opened === undefined) returnTo.current?.focus(); }, [opened]);
  const open = (row: Row) => {
    returnTo.current = document.activeElement as HTMLElement | null;
    setOpened({ row });
  };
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
