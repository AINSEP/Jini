/** @file Runs one read, and again when what was asked changes or the person presses Retry. */
import { useEffect, useRef, useState } from 'react';
import { failureOf, type ReadFailure } from './model.js';

export interface ReadState<T> {
  readonly value?: T;
  readonly error?: ReadFailure;
  readonly loading: boolean;
  readonly retry: () => void;
}

/** `key` says what is asked. The read itself is not watched, so a host that builds `data` on every
 * render does not start a request loop. */
/** How a component is given its read hook, so a test or a host can supply its own. */
export interface ReadHooked {
  readonly useReadHook?: typeof useRead | undefined;
}

/** `filter` is what the panel itself narrows by, so that it reads again while `key` still does. */
export function useRead<T>(read: () => Promise<T>, key: unknown, filter = ''): ReadState<T> {
  const latest = useRef(read);
  latest.current = read;
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<Omit<ReadState<T>, 'retry'>>({ loading: true });
  useEffect(() => {
    // An answer that arrives after the question changed is dropped.
    let current = true;
    setState(previous => (previous.value === undefined ? { loading: true } : { value: previous.value, loading: true }));
    latest.current().then(
      value => { if (current) setState({ value, loading: false }); },
      (error: unknown) => { if (current) setState({ error: failureOf(error), loading: false }); },
    );
    return () => { current = false; };
  }, [key, filter, attempt]);
  return { ...state, retry: () => setAttempt(count => count + 1) };
}
