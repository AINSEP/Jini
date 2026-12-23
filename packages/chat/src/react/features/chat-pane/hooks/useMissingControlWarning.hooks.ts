import { useEffect, useRef } from 'react';

import type { ChatPaneControlProp, ChatPaneProps } from '../types.js';

/** Replaced by the consumer's bundler; typed here because this package builds for the browser. */
declare const process: { readonly env: { readonly NODE_ENV?: string } };

function isDevelopment(): boolean {
  try {
    return process.env.NODE_ENV !== 'production';
  } catch {
    // A page served without a bundler has no `process`: stay quiet rather than break the pane.
    return false;
  }
}

/** The control props the host left out without saying so. O(1). */
function missingControls(props: ChatPaneProps): readonly ChatPaneControlProp[] {
  // `embed` renders none of the composer or folder controls, whatever the host passes.
  const embed = props.variant === 'embed';
  const covered: Record<ChatPaneControlProp, boolean> = {
    runtimeAccess: props.runtimeAccess !== undefined || props.agents !== undefined,
    uploadAttachments: embed || props.uploadAttachments !== undefined,
    workingDirectoryAccess: embed || props.workingDirectoryAccess !== undefined
      || props.workingDirectoryControlPlacement === 'none',
    composerSlots: embed || props.composerSlots !== undefined,
  };
  const declared = new Set(props.omittedControls);
  return (Object.keys(covered) as ChatPaneControlProp[]).filter((name) => !covered[name] && !declared.has(name));
}

/**
 * One development-only warning per mount, naming every control prop that is missing: `ChatPane`
 * hides a control whose prop is absent, which otherwise gives no hint that anything is left to wire.
 */
export function useMissingControlWarning({ props }: { readonly props: ChatPaneProps }, _optional: Record<string, never> = {}): void {
  const mounted = useRef(props);
  // A ref, not the effect alone: StrictMode runs mount effects twice.
  const warned = useRef(false);
  useEffect(() => {
    if (warned.current || !isDevelopment()) return;
    warned.current = true;
    const missing = missingControls(mounted.current);
    if (missing.length === 0) return;
    console.warn(
      `ChatPane: ${missing.join(', ')} not passed, so the matching controls are hidden or empty. `
      + 'Pass them (createDaemonChatPaneProps supplies the daemon defaults), '
      + 'or list the ones left out on purpose in omittedControls.',
    );
  }, []);
}
