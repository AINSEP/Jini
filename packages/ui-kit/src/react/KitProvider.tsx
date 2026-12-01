import { useEffect, type ReactNode } from 'react';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import type { KitProviderProps } from './types.js';
import { KitContext, sharedKitContextState, isDevelopment } from './context.js';
import { useKitProvider, renderOverlay } from './Kit.hooks.js';
export function KitProvider({ useKitProviderHook = useKitProvider, ...props }: KitProviderProps & { useKitProviderHook?: typeof useKitProvider }) {
  const value = useKitProviderHook(props);
  useEffect(() => {
    if (!isDevelopment({})) return;
    const versions = [...sharedKitContextState.versions];
    const reported = sharedKitContextState.reportedVersions ??= new Set<string>();
    for (const version of versions.slice(1)) {
      if (reported.has(version)) continue;
      reported.add(version);
      const logger = value.report ?? createConsoleLogger({ prefix: '@jini-ai/ui-kit' });
      logger.warn({ message: 'Version skew detected; sharing contract-major 1 context.' }, { meta: { versions } });
    }
  });
  return <KitContext.Provider value={value}>{props.children}</KitContext.Provider>;
}
export function Overlay(props: { children: ReactNode; container: HTMLElement | null }) {
  return renderOverlay(props);
}
