'use client';

import { reloadCurrentTab, STALE_CHUNK_MESSAGE } from '@jini-ai/core/stale-chunk';

import { Toast, type ToastPlacement } from '../../react/components/Toast.js';
import { withClassName } from '../../utils/class-names.js';
import { useT } from '../i18n/index.js';
import { useBuildIdentity, type BuildIdentitySource } from './use-build-identity.js';

export interface StaleBuildNoticeProps {
  /** Endpoint URL or fetcher for the server's build identity. */
  source: BuildIdentitySource;
  placement?: ToastPlacement;
  className?: string;
  useBuildIdentityHook?: typeof useBuildIdentity;
  useTHook?: typeof useT;
}

/**
 * Non-blocking "a newer version is running" notice with Reload and Dismiss. It only ever reloads on
 * a click, because a reload discards unsaved work.
 */
export function StaleBuildNotice({
  source, placement = 'bottom', className, useBuildIdentityHook = useBuildIdentity, useTHook = useT,
}: StaleBuildNoticeProps) {
  const { showNotice, dismiss } = useBuildIdentityHook({ source });
  const t = useTHook();
  if (!showNotice) return null;
  return (
    <Toast
      message={t(STALE_CHUNK_MESSAGE)}
      actionLabel={t('Reload')}
      onAction={() => reloadCurrentTab(window)}
      onDismiss={dismiss}
      // Pinned: it must still be there when the person comes back to the tab.
      ttlMs={0}
      placement={placement}
      className={withClassName({ base: 'jini-stale-build', extra: className })}
    />
  );
}
