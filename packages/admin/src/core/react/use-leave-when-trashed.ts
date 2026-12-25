import { useEffect, useRef } from "react";

/**
 * Runs an editor's "nothing to lose, go back to the list" step once, when its record turns out to be
 * in Trash. Only at that moment: an edit undone later must not move the person off the page.
 */
export function useLeaveWhenTrashed(
  { inTrash, leaveIfClean }: { inTrash: boolean; leaveIfClean: () => unknown },
  _optional: Record<string, never> = {},
): void {
  const latest = useRef(leaveIfClean);
  latest.current = leaveIfClean;
  useEffect(() => {
    if (inTrash) void latest.current();
  }, [inTrash]);
}
