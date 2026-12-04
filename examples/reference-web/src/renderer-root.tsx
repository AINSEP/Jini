import { StrictMode, type ReactNode } from 'react';
import { ExtEventErrorBoundary } from '@jini-ai/chat/react';
import { createRoot } from 'react-dom/client';
import { createErrorCatalog } from '@jini-ai/core/errors/catalog';
import { createErrorReporter } from '@jini-ai/core/errors/reporter';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { KitErrorBoundary, UiFailureProvider, ownsKitRenderFailure, installWhiteScreenDetector } from '@jini-ai/ui';
import { mountRenderer, type RendererRoot } from '@jini-ai/ui/browser';

export function mountReferenceRenderer({ app, title }: { app: ReactNode; title: string }): RendererRoot {
  const reporter = createErrorReporter({
    ids: { newId: () => `ERR-${crypto.randomUUID().replaceAll('-', '').slice(0, 16).match(/.{4}/g)!.join('-').toUpperCase()}` },
    clock: { nowMs: () => Date.now() },
    logger: createConsoleLogger({ prefix: '[Jini reference]' }),
    observability: { reportError: () => undefined },
    catalog: createErrorCatalog({ sentences: [], scopes: [] }),
    versions: { app: 'reference-web', jini: 'reference-web' },
  });
  const incident = { reporter, step: 'Open reference application', operation: 'reference.render' };
  const record = (error: unknown): void => { reporter.record({ ...incident, error }); };
  const root = mountRenderer({ document, createRoot, app }, {
    onMounted: () => document.documentElement.setAttribute('data-app-mounted', '1'),
    rootOptions: {
      onCaughtError: (error, info) => {
        if (!ownsKitRenderFailure(info) && !ExtEventErrorBoundary.ownsRenderFailure(info)) record(error);
      },
      onUncaughtError: record,
    },
    wrap: children => <StrictMode>
      <UiFailureProvider reporter={reporter}>
        <ExtEventErrorBoundary.ReporterProvider reporter={reporter}>
          <KitErrorBoundary title={title} incident={incident}>{children}</KitErrorBoundary>
        </ExtEventErrorBoundary.ReporterProvider>
      </UiFailureProvider>
    </StrictMode>,
  });
  installWhiteScreenDetector({
    rootElementId: 'root',
    reporter: () => {
      reporter.record({
        error: new Error('The renderer did not mount before the boot deadline.'),
        step: 'Mount reference application',
        operation: 'reference.boot',
      });
    },
  });
  return root;
}
