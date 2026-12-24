/** @file Runs one read, and again when what was asked changes or the person presses Retry. */
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { failureOf, type ReadFailure } from './model.js';

export interface ReadState<T> {
  readonly value?: T;
  readonly error?: ReadFailure;
  readonly loading: boolean;
  readonly retry: () => void;
}

/** How a component is given its read hook, so a test or a host can supply its own. */
export interface ReadHooked {
  readonly useReadHook?: typeof useRead | undefined;
}

/** Given by the page: asks every block again, so a server that answers again is seen by all of them
 * after one Retry. */
export const ReadAllAgain = createContext<(() => void) | undefined>(undefined);

/** What is shown while asking again. A failure stays, so that its Retry button stays where it is. */
function asAgain<T>({ value, error }: Omit<ReadState<T>, 'retry'>): Omit<ReadState<T>, 'retry'> {
  if (error !== undefined) return { error: { ...error, reading: true }, loading: true };
  return value === undefined ? { loading: true } : { value, loading: true };
}

/** `key` says what is asked. The read itself is not watched, so a host that builds `data` on every
 * render does not start a request loop.
 * `filter` is what the panel itself narrows by, so that it reads again while `key` still does.
 * `loading` is true from the first render that asks something new: what is held then answers the
 * question before. */
export function useRead<T>(read: () => Promise<T>, key: unknown, filter = ''): ReadState<T> {
  const latest = useRef(read);
  latest.current = read;
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<Omit<ReadState<T>, 'retry'>>({ loading: true });
  const readAll = useContext(ReadAllAgain);
  const asking = [key, filter, attempt] as const;
  const answered = useRef<readonly unknown[]>(asking);
  useEffect(() => {
    // An answer that arrives after the question changed is dropped.
    let current = true;
    setState(asAgain);
    latest.current().then(
      value => { if (current) { answered.current = asking; setState({ value, loading: false }); } },
      (error: unknown) => { if (current) { answered.current = asking; setState({ error: failureOf(error), loading: false }); } },
    );
    return () => { current = false; };
  }, [key, filter, attempt]);
  const stale = asking.some((part, index) => !Object.is(part, answered.current[index]));
  return { ...state, loading: state.loading || stale, retry: () => { setAttempt(count => count + 1); readAll?.(); } };
}
