/** The only React adapter for the vanilla diagram lifecycle; providers own any internal roots. */
import { useEffect, useRef, type ComponentType, type ReactElement } from 'react';
import { InteractiveUiRegistry, type InteractiveComponentEntry } from '../interactive-ui/registry.js';
import { createProviderRegistry } from '@jini-ai/core/provider-registry';
import type { DiagramSpec, DiagramTheme } from '@jini-ai/core/contracts/diagrams';
import { DEFAULT_DIAGRAM_THEME } from './theme.js';
import { mountDiagram, type MountedDiagram, type MountDiagramOptions } from './browser.js';
import { diagramCatalogManifests } from './catalog-manifests.js';
import type { DiagramProviderRegistry } from './registry.js';
import { diagramComponentPropsSchema } from './contract.js';

export interface DiagramHostProps {
  readonly spec: DiagramSpec;
  readonly registry: DiagramProviderRegistry;
  readonly theme?: DiagramTheme;
  readonly siteProvider?: string | undefined;
  readonly provider?: string | undefined;
  readonly onProviderError?: MountDiagramOptions['onProviderError'];
}

/** React owns only the container; mountDiagram owns its descendants and lifecycle. */
export function DiagramHost({
  spec, registry, theme = DEFAULT_DIAGRAM_THEME, siteProvider, provider, onProviderError,
}: DiagramHostProps): ReactElement {
  const element = useRef<HTMLDivElement>(null);
  const instance = useRef<MountedDiagram | undefined>(undefined);
  const previous = useRef({ spec, theme });
  useEffect(() => {
    // The container `<div>` below is rendered unconditionally, so React has always attached the ref
    // by the time this effect runs.
    const mounted = mountDiagram({ element: element.current!, spec, registry }, {
      theme,
      ...(siteProvider === undefined ? {} : { siteProvider }),
      ...(provider === undefined ? {} : { provider }),
      ...(onProviderError ? { onProviderError } : {}),
    });
    instance.current = mounted; previous.current = { spec, theme };
    return () => { mounted.destroy({}); instance.current = undefined; };
    // Registry snapshots and pins define a lifecycle. Data/theme changes use update below.
  }, [registry, siteProvider, provider, onProviderError]);
  useEffect(() => {
    if (previous.current.spec === spec && previous.current.theme === theme) return;
    previous.current = { spec, theme }; void instance.current?.update({ spec, theme });
  }, [spec, theme]);
  return <div ref={element} className="jini-diagram-host" />;
}

type DiagramHostOptions = Pick<DiagramHostProps, 'siteProvider' | 'provider' | 'theme' | 'onProviderError'>;

/** The A2UI props are the DiagramSpec itself; the catalog's propsSchema is the same schema, so this
 * parse is a second gate for direct React use, never the only one. The host-injected action
 * callback is not part of the spec and is stripped before the strict parse. */
function diagramComponent({ providers, ...options }: { providers: DiagramProviderRegistry } & DiagramHostOptions): ComponentType<Record<string, unknown>> {
  return function RegisteredDiagram(props: Record<string, unknown>): ReactElement {
    const { onRowClick: _onRowClick, ...spec } = props;
    const parsed = diagramComponentPropsSchema.parse(spec);
    return <DiagramHost spec={parsed} registry={providers} {...options} />;
  };
}

/** Create a snapshot for validation AND rendering. The entries are exactly the headless catalog
 * manifests (same id, schema and provider), each with a component.
 * A registry with no admitted provider still resolves `Diagram`; it draws the list fallback.
 * @example createDiagramInteractiveRegistry({ registry: base, providers }, { siteProvider: 'plugin.dagre' })
 */
export function createDiagramInteractiveRegistry(
  { registry, providers }: { registry: InteractiveUiRegistry; providers: DiagramProviderRegistry },
  options: DiagramHostOptions = {},
): InteractiveUiRegistry {
  const admitted = providers.list().filter(({ enabled }) => enabled).map(({ id }) => ({ id }));
  const manifests = diagramCatalogManifests({ providers: admitted }, { siteProvider: options.siteProvider, provider: options.provider });
  const Component = diagramComponent({ providers, ...options });
  const components = createProviderRegistry<InteractiveComponentEntry>({ contract: 'diagram-components' }, {
    seed: manifests.map(manifest => ({ id: manifest.id.toLowerCase(), provider: { ...manifest, Component } })),
  });
  const existing = registry.list().filter(({ capabilities }) => !capabilities.includes('diagram'));
  return new InteractiveUiRegistry({ entries: [...components.list().map(({ provider }) => provider), ...existing] });
}
