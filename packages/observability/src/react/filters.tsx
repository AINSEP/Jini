/** @file Narrowing one panel's read, in the reader rather than over the rows already here, so that a
 * row limit cannot hide what was asked for. */
import { useEffect, useRef, useState } from 'react';

export const NOTHING_MATCHES = 'Nothing matches this filter in this time range.';
/** How long typing has to pause before a search is read. */
const TYPING = 300;

/** One choice among the values the rows hold. Offered only when there is something to choose between. */
export function Choice({ label, all, picked, pick, found, loading, translate, text = value => value }: {
  label: string;
  all: string;
  picked: string;
  pick: (value: string) => void;
  found: readonly string[];
  loading: boolean;
  translate: (key: string) => string;
  text?: (value: string) => string;
}) {
  // A narrowed read holds only the picked value, so the choices are those of the last read without one.
  const seen = useRef<readonly string[]>([]);
  if (picked === '' && !loading) seen.current = [...new Set(found)].sort();
  const options = picked === '' || seen.current.includes(picked) ? seen.current : [picked, ...seen.current];
  if (options.length < 2 && picked === '') return null;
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
