import { useCallback, useEffect, useState, type RefObject } from 'react';

/** Below this editor width the details panel lies over the slide instead of standing beside it. */
export const overlayWidth = 720;

/** Counts the mounted parts of one kind, so the panel and its button know whether the other exists. */
function usePresence() {
  const [count, setCount] = useState(0);
  const register = useCallback(() => {
    setCount((value) => value + 1);
    return () => setCount((value) => value - 1);
  }, []);
  return [count > 0, register] as const;
}

export type DetailsPanel = {
  /** False only while a button that can bring the panel back is on screen. */
  shown: boolean;
  /** Both a panel and its button are mounted. */
  toggleable: boolean;
  /** An open draft keeps the panel, because it holds the Save and Discard buttons. */
  locked: boolean;
  narrow: boolean;
  hasPanel: boolean;
  toggle(): void;
  registerPanel(): () => void;
  registerToggle(): () => void;
};

export function useDetailsPanel(root: RefObject<HTMLElement | null>, draft: boolean): DetailsPanel {
  const [hasPanel, registerPanel] = usePresence();
  const [hasToggle, registerToggle] = usePresence();
  const [narrow, setNarrow] = useState(false);
  const [chosen, setChosen] = useState<boolean>();
  useEffect(() => {
    const element = root.current;
    const Resize = element?.ownerDocument.defaultView?.ResizeObserver;
    // Without resize observation the editor cannot be measured, so it keeps the wide layout.
    if (!element || !Resize) return;
    const observer = new Resize(([entry]) => {
      const width = entry?.contentRect.width;
      if (width) setNarrow(width < overlayWidth);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [root]);
  // A choice made at one width does not carry over to the other: an overlay must not open by itself.
  useEffect(() => setChosen(undefined), [narrow]);
  const toggleable = hasPanel && hasToggle;
  const shown = !toggleable || draft || (chosen ?? !narrow);
  return {
    shown, toggleable, locked: draft, narrow, hasPanel, registerPanel, registerToggle,
    toggle: () => setChosen(!shown),
  };
}
