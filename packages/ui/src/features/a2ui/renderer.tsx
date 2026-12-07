import type { ReactNode } from 'react';
import type { InteractiveUiRegistry } from '../interactive-ui/registry.js';
import type { A2uiInterpreter, ComponentInstance, DynamicValue, ResolveResult, UpdateDataModelMessage } from '@jini-ai/protocol/a2ui';
import { useA2uiSurfaceRoot } from './use-a2ui-surface.js';
import { createA2uiActionHandler, createA2uiNodeHelpers, renderA2uiPrimitive } from './renderer.hooks.js';

// Explicit provider contracts, not a guessed common callback. Display-only cards/charts
// have no action callback; custom interactive entries can declare their own `actionProp`.
const PROVIDER_ACTION_PROPS: ReadonlyMap<string, string> = new Map([
  ['native.data-table', 'onRowClick'],
  ['shadcn.data-table', 'onRowClick'],
  ['shadcn.button', 'onPress'],
  ['shadcn.checkbox', 'onCheckedChange'],
  ['shadcn.radio-group', 'onValueChange'],
  ['shadcn.text-input', 'onValueChange'],
  ['shadcn.select', 'onValueChange'],
]);

export interface A2uiSurfaceRendererProps {
  readonly interpreter: A2uiInterpreter;
  readonly surfaceId: string;
  readonly registry: InteractiveUiRegistry;
  /** Rendered when the surface has no root component yet (still streaming in, or doesn't exist). */
  readonly fallback?: ReactNode;
  readonly onDataModelChange?: (message: UpdateDataModelMessage) => void;
  /** Defaults to true. Display-only surfaces must not run actions or write model data. */
  readonly interactive?: boolean;
  readonly onAction?: (componentId: string) => void;
  readonly decorate?: (componentId: string, content: ReactNode) => ReactNode;
  /** An admitted host adapter can render explicit child slots. Undefined uses the normal renderer. */
  readonly renderComponent?: (input: A2uiRenderComponentInput) => ReactNode;
}

export interface A2uiRenderComponentInput {
  readonly component: ComponentInstance;
  readonly interactive: boolean;
  readonly renderChild: (id: string) => ReactNode;
  readonly resolve: (value: DynamicValue) => ResolveResult;
  readonly onAction: () => void;
}

type NodePresentation = Pick<A2uiSurfaceRendererProps, 'interactive' | 'decorate' | 'renderComponent'>;

export interface NodeProps {
  readonly interpreter: A2uiInterpreter;
  readonly surfaceId: string;
  readonly registry: InteractiveUiRegistry;
  readonly componentId: string;
  readonly ancestors: ReadonlySet<string>;
  readonly onAction: (componentId: string) => void;
  readonly onDataModelChange?: (message: UpdateDataModelMessage) => void;
  readonly presentation?: NodePresentation;
}

function renderRegistryComponent({ component, registry, componentId, onAction, interactive }: {
  component: ComponentInstance;
  registry: InteractiveUiRegistry;
  componentId: string;
  onAction: NodeProps['onAction'];
  interactive: boolean;
}, _options: Record<string, never> = {}): ReactNode {
  const entry = registry.resolveById({ id: component.component });
  if (!entry) {
    return (
      <span className="a2ui-placeholder" data-a2ui-status="unrenderable-type" data-a2ui-component-id={componentId}>
        ⚠ no renderer yet for component type "{component.component}"
      </span>
    );
  }
  const RegistryComponent = entry.Component;
  // `onRowClick` belongs to `native.data-table`/`shadcn.data-table`, not a generic
  // per-component-type feedback convention — each non-table provider needs an explicit
  // callback contract, supplied by the built-in map or its registry entry, not a guess.
  // Unannotated custom entries retain the old table callback for compatibility.
  const actionProp = entry.actionProp ?? PROVIDER_ACTION_PROPS.get(entry.id) ?? 'onRowClick';
  if (!interactive) return <RegistryComponent {...component.props} />;
  return <RegistryComponent {...component.props} {...{ [actionProp]: () => onAction(componentId) }} />;
}

function renderContent({ props, component, childProps }: {
  props: NodeProps; component: ComponentInstance; childProps: Omit<NodeProps, 'componentId'>;
}): ReactNode {
  const { interpreter, surfaceId, registry, componentId, onAction, presentation } = props;
  const interactive = presentation?.interactive !== false;
  const renderChild = (id: string): ReactNode => <RenderNode key={id} {...childProps} componentId={id} />;
  const adapted = presentation?.renderComponent?.({
    component, interactive, renderChild,
    resolve: value => interpreter.resolve({ surfaceId, value }),
    onAction: () => onAction(componentId),
  });
  if (adapted !== undefined) return adapted;
  const helpers = createA2uiNodeHelpers({ interpreter, surfaceId, childProps, renderNode: RenderNode });
  const primitive = renderA2uiPrimitive({ ...props, ...helpers, component, renderChild, interactive });
  if (primitive !== undefined) return primitive;
  return renderRegistryComponent({ component, registry, componentId, onAction, interactive });
}

/**
 * Recursively walks a surface's component map from `componentId` — same shape as
 * `@jini-ai/chat/react`'s `A2uiSurfaceCard`'s `RenderComponent` (cycle guard via `ancestors`,
 * degrade-sanely placeholders, never a crash), extended with one more fallback: a catalog type
 * this switch has no basic-primitive case for is resolved against `registry` before falling back
 * to the "no renderer" placeholder — that's what lets a `native.data-table`/`shadcn.data-table`
 * sit inside a `Column` alongside `Text`/`Button`, which the basic-only renderer can't do.
 *
 * Basic-type coverage mirrors `A2uiSurfaceCard` (Text/Column/Row/Button/Card and numeric TextField);
 * Card wraps one registry component. The remaining
 * basic types (List/Tabs/Modal/Divider/other inputs) are not implemented here either — same honest
 * "not done yet" as the component this one is modeled on, not a silent gap.
 */
function RenderNode(props: NodeProps): ReactNode {
  const { interpreter, surfaceId, componentId, ancestors, presentation, ...rest } = props;
  if (ancestors.has(componentId)) {
    return (
      <span className="a2ui-placeholder a2ui-placeholder-cycle" data-a2ui-status="cycle" data-a2ui-component-id={componentId}>
        ⟲ circular reference at "{componentId}"
      </span>
    );
  }
  const surface = interpreter.getSurface({ surfaceId });
  const component = surface?.components.get(componentId);
  if (!component) {
    return (
      <span className="a2ui-placeholder a2ui-placeholder-missing" data-a2ui-status="missing" data-a2ui-component-id={componentId}>
        ⚠ missing component "{componentId}"
      </span>
    );
  }

  const nextAncestors = new Set(ancestors);
  nextAncestors.add(componentId);
  const childProps = { ...rest, interpreter, surfaceId, ancestors: nextAncestors, ...(presentation ? { presentation } : {}) };
  const content = renderContent({ props, component, childProps });
  return presentation?.decorate ? presentation.decorate(componentId, content) : content;
}

/**
 * Resolves an A2UI surface's full component tree — root and its recursive children — mixing
 * basic layout/text primitives with `registry`-sourced components. See `RenderNode`'s own doc
 * for coverage and the fallback resolution order.
 */
export function A2uiSurfaceRenderer({
  interpreter, surfaceId, registry, fallback, onDataModelChange, onAction: actionPort,
  useA2uiSurfaceRootHook = useA2uiSurfaceRoot, ...presentation
}: A2uiSurfaceRendererProps & { useA2uiSurfaceRootHook?: typeof useA2uiSurfaceRoot }): ReactNode {
  const root = useA2uiSurfaceRootHook({ interpreter: interpreter, surfaceId: surfaceId });
  if (!root) return fallback ?? null;

  const interactive = presentation.interactive !== false;
  const onAction = interactive ? actionPort ?? createA2uiActionHandler({ interpreter, surfaceId }) : () => {};

  return (
    <RenderNode
      interpreter={interpreter}
      surfaceId={surfaceId}
      registry={registry}
      componentId={root.id}
      ancestors={new Set()}
      {...(interactive && onDataModelChange ? { onDataModelChange } : {})}
      presentation={presentation}
      onAction={onAction}
    />
  );
}
