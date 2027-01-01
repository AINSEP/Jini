import { StrictMode, type ComponentType, type ReactNode } from 'react';
import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import { tryRecordFailureReference, type ActionFailureReporter } from '@jini-ai/core/errors/reporter';
import { installWhiteScreenDetector } from '../features/observability/white-screen.js';
import { KitErrorBoundary, UiFailureProvider, ownsKitRenderFailure } from '../react/components/KitErrorBoundary.js';
import { mountRenderer, type MountRendererDeps, type RendererRoot } from './mount-renderer.js';

type RendererIncident = { step: string; operation: string };
type ExtensionRecovery = {
  ReporterProvider: ComponentType<{ reporter: ActionFailureReporter; children: ReactNode }>;
  ownsRenderFailure: (info: { errorBoundary?: unknown }) => boolean;
};

/** Mount a renderer with incident ownership and the initial mount detector. */
export function mountRecoveringRenderer(
  { document, createRoot, app, title, reporter, renderIncident, bootIncident }: MountRendererDeps & {
    document: Document;
    title: string;
    reporter: ActionFailureReporter;
    renderIncident: RendererIncident;
    bootIncident: RendererIncident;
  },
  { rootId = 'root', extensionRecovery, strictMode = true }: { rootId?: string; strictMode?: boolean; extensionRecovery?: ExtensionRecovery } = {},
): { root: RendererRoot; stopMountDetector: () => void } {
  const record = (error: unknown): void => { tryRecordFailureReference({ ...renderIncident, error }, { reporter }); };
  const ReporterProvider = extensionRecovery?.ReporterProvider;
  const root = mountRenderer({ document, createRoot, app }, {
    rootId,
    onMounted: () => document.documentElement.setAttribute('data-app-mounted', '1'),
    rootOptions: {
      onCaughtError: (error, info) => {
        if (ownsKitRenderFailure(info)) return;
        // An extension boundary can own its incident without tying the UI kit to its package.
        const owned = orFallbackSync({
          work: () => extensionRecovery?.ownsRenderFailure(info),
          step: 'Resolve renderer incident owner',
          fallback: false,
        });
        if (!owned) record(error);
      },
      onUncaughtError: record,
    },
    wrap: children => {
      const boundary = <KitErrorBoundary title={title} incident={{ ...renderIncident, reporter }}>{children}</KitErrorBoundary>;
      const tree = (
        <UiFailureProvider reporter={reporter}>
          {ReporterProvider ? <ReporterProvider reporter={reporter}>{boundary}</ReporterProvider> : boundary}
        </UiFailureProvider>
      );
      return strictMode ? <StrictMode>{tree}</StrictMode> : tree;
    },
  });
  const stopMountDetector = installWhiteScreenDetector({
    document, rootElementId: rootId,
    reporter: () => {
      tryRecordFailureReference({
        ...bootIncident, error: new Error('The renderer did not mount before the boot deadline.'),
      }, { reporter });
    },
  });
  return { root, stopMountDetector };
}
