import type { ReactNode } from 'react';
import { ExtEventErrorBoundary } from '@jini-ai/chat/react';
import { createRoot } from 'react-dom/client';
import { createErrorCatalog } from '@jini-ai/core/errors/catalog';
import { createErrorReporter } from '@jini-ai/core/errors/reporter';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { mountRecoveringRenderer, type RendererRoot } from '@jini-ai/ui/browser';
import { HostProviders } from './host-providers.js';

export function mountReferenceRenderer({ app, title }: { app: ReactNode; title: string }): RendererRoot {
  const reporter = createErrorReporter({
    ids: { newId: () => `ERR-${crypto.randomUUID().replaceAll('-', '').slice(0, 16).match(/.{4}/g)!.join('-').toUpperCase()}` },
    clock: { nowMs: () => Date.now() },
    logger: createConsoleLogger({ prefix: '[Jini reference]' }),
    observability: { reportError: () => undefined },
    catalog: createErrorCatalog({ sentences: [], scopes: [] }),
    versions: { app: 'reference-web', jini: 'reference-web' },
  });
  return mountRecoveringRenderer({
    document, createRoot, app: <HostProviders>{app}</HostProviders>, title, reporter,
    renderIncident: { step: 'Open reference application', operation: 'reference.render' },
    bootIncident: { step: 'Mount reference application', operation: 'reference.boot' },
  }, {
    extensionRecovery: {
      ReporterProvider: ExtEventErrorBoundary.ReporterProvider,
      ownsRenderFailure: ExtEventErrorBoundary.ownsRenderFailure,
    },
  }).root;
}
