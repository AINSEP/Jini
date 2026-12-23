import { createConsoleLogger, type Logger } from '@jini-ai/core/primitives';
import { useEffect, useRef } from 'react';

import type { ChatPaneControlProp, ChatPaneProps } from '../types.js';

interface BuildEnvironment { readonly NODE_ENV?: string }

/** Typed here because this package builds for the browser. */
declare const process: { readonly env: BuildEnvironment };

function isDevelopmentEnvironment({ env = process.env }: { env?: BuildEnvironment } = {}): boolean {
  return env.NODE_ENV !== 'production';
}

function isDevelopment({ isDevMode }: Pick<ChatPaneProps, 'isDevMode'>): boolean {
  if (isDevMode !== undefined) return isDevMode;
  try {
    return isDevelopmentEnvironment();
  } catch {
    // A browser page usually has no `process`: stay quiet rather than break the pane.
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
export function useMissingControlWarning(
  { props }: { readonly props: ChatPaneProps },
  { logger = createConsoleLogger({ prefix: 'ChatPane:' }) }: { readonly logger?: Pick<Logger, 'warn'> } = {},
): void {
  const mounted = useRef(props);
  // A ref, not the effect alone: StrictMode runs mount effects twice.
  const warned = useRef(false);
  useEffect(() => {
    if (warned.current || !isDevelopment(mounted.current)) return;
    warned.current = true;
    const missing = missingControls(mounted.current);
    if (missing.length === 0) return;
    logger.warn({ message:
      `${missing.join(', ')} not passed, so the matching controls are hidden or empty. `
      + 'Pass them (createDaemonChatPaneProps supplies the daemon defaults), '
      + 'or list the ones left out on purpose in omittedControls.' });
  }, []);
}
