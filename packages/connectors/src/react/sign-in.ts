/** @file Notices a sign-in that finished in another window: re-reads on focus and names what signed in. */

import { useEffect, useRef, useState } from 'react';
import type { UseConnectorInstallerResult } from './hooks.js';

/**
 * Re-reads the installed list when the window regains focus or becomes visible
 * while a sign-in is outstanding. It stays idle otherwise, so focus never clears an unrelated failure.
 *
 * @returns Titles of connections that went from needing sign-in to connected.
 * @complexity O(installed) per change.
 */
export function useSignInNotice({
  installed,
  refresh,
  revalidate,
}: Pick<UseConnectorInstallerResult, 'installed' | 'refresh' | 'revalidate'>): readonly string[] {
  const reread = revalidate ?? refresh;
  const waiting = useRef<ReadonlySet<string>>(new Set());
  const [signedIn, setSignedIn] = useState<readonly string[]>([]);
  const outstanding = installed.some((row) => row.status === 'needs_auth');

  useEffect(() => {
    const done = installed.filter((row) => row.status === 'connected' && waiting.current.has(row.id));
    waiting.current = new Set(installed.filter((row) => row.status === 'needs_auth').map((row) => row.id));
    if (done.length > 0) setSignedIn(done.map((row) => row.title));
  }, [installed]);

  useEffect(() => {
    if (!outstanding) return undefined;
    const onReturn = () => {
      if (document.visibilityState !== 'hidden') reread();
    };
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [outstanding, reread]);

  return signedIn;
}
