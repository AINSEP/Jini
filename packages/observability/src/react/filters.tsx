/** @file Narrowing one panel's read, in the reader rather than over the rows already here, so that a
 * row limit cannot hide what was asked for. */
import { useEffect, useRef, useState } from 'react';
import type { ReadState } from './use-read.js';

export const NOTHING_MATCHES = 'Nothing matches this filter in this time range.';
/** How long typing has to pause before a search is read. */
const TYPING = 300;

/** The rows of a read that was not narrowed, or `undefined` when what is held is not one. */
export function unnarrowed<Row>(state: ReadState<{ readonly rows: readonly Row[] }>, narrowed: boolean): readonly Row[] | undefined {
  return narrowed || state.loading ? undefined : state.value?.rows;
}

/** Whether a list is worth narrowing: it has had rows, or is narrowed. Then kept, so that a reload
 * does not take a filter from under the keyboard. */
export function useWorthFiltering(state: ReadState<{ readonly rows: readonly unknown[] }>, narrowed: boolean): boolean {
  const worth = useRef(false);
  worth.current ||= narrowed || (state.value?.rows.length ?? 0) > 0;
  return worth.current;
}

/** A panel takes the hook as a prop, so that a test can supply its own. */
export interface WorthFilteringHooked {
  useWorthFilteringHook?: typeof useWorthFiltering | undefined;
}

/** One choice among the values the rows hold. Offered only when there is something to choose between,
 * and then kept, so that a reload does not take it from under the keyboard. */
export function Choice({ label, all, picked, pick, found, translate, text = value => value }: {
  label: string;
  all: string;
  picked: string;
  pick: (value: string) => void;
  /** The values of a read that was not narrowed, or the fixed list of them. `undefined` keeps the
   * last ones: a narrowed read holds only what was picked. */
  found: readonly string[] | undefined;
  translate: (key: string) => string;
  text?: (value: string) => string;
}) {
  const seen = useRef<readonly string[]>([]);
  const shown = useRef(false);
  if (found !== undefined) seen.current = [...new Set(found)].sort();
  const options = picked === '' || seen.current.includes(picked) ? seen.current : [picked, ...seen.current];
  shown.current ||= options.length >= 2 || picked !== '';
  if (!shown.current) return null;
  return (
    <select aria-label={translate(label)} value={picked} onChange={event => pick(event.target.value)}>
      <option value="">{translate(all)}</option>
      {options.map(value => <option key={value} value={value}>{text(value)}</option>)}
    </select>
  );
}

export function Search({ label, search }: { label: string; search: (typed: string) => void }) {
  const [typed, setTyped] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => search(typed.trim()), TYPING);
    return () => clearTimeout(timer);
  }, [typed, search]);
  return (
    <input type="search" aria-label={label} placeholder={label} value={typed} onChange={event => setTyped(event.target.value)} />
  );
}
