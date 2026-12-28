import { createA2uiInterpreter, type A2uiInterpreter } from '@jini-ai/protocol/a2ui';
import { createElement, useMemo, version as reactVersion, type ReactNode } from 'react';
import { canvasRootId, compileCanvas, type CanvasDocument, type CanvasFailure, type CanvasIssue, type CanvasJsonObject } from './core/index.js';
import { canvasFailure } from './core/document.js';
import type { CanvasRenderProps, CanvasViewPorts } from './ports.js';

export interface ViewCanvasProps {
  readonly pageId: string;
  readonly document: CanvasDocument;
  readonly ports: CanvasViewPorts;
  readonly mode?: 'live' | 'preview';
  readonly fallback?: ReactNode;
  /** A live model snapshot. Supply a new object when resolved values change. Preview ignores it. */
  readonly resolvedData?: CanvasJsonObject | undefined;
  readonly renderFailure?: (issue: CanvasIssue) => ReactNode;
}

type Surface = CanvasFailure | { readonly ok: true; readonly interpreter: A2uiInterpreter };

function prepareSurface({ pageId, document, ports, mode, dataModel }: Pick<ViewCanvasProps, 'pageId' | 'document' | 'ports' | 'mode'> & {
  dataModel: CanvasJsonObject | undefined;
}): Surface {
  const result = compileCanvas({ value: document, catalog: ports.catalog, surfaceId: pageId },
    mode === 'preview' || dataModel === undefined ? {} : { dataModel });
  if (!result.ok) return result;
  const interpreter = createA2uiInterpreter({ catalog: ports.catalog.runtime, clock: ports.clock, ids: ports.ids },
    { rootId: canvasRootId(document) });
  for (const raw of result.messages) {
    const applied = interpreter.applyAgentMessage({ raw });
    if (applied.rendererMessages.length || applied.unattributedViolation) return canvasFailure('invalid-document');
  }
  return { ok: true, interpreter };
}

function isHostAction(action: unknown): boolean {
  if (typeof action !== 'object' || action === null || 'functionCall' in action) return false;
  if (!('event' in action)) return false;
  const event = action.event;
  return typeof event === 'object' && event !== null && 'name' in event && typeof event.name === 'string';
}

function actionPort({ interpreter, pageId, dispatch }: {
  interpreter: A2uiInterpreter; pageId: string; dispatch: CanvasViewPorts['dispatchAction'];
}): CanvasRenderProps['onAction'] {
  return nodeId => {
    if (!dispatch) return;
    const action = interpreter.getSurface({ surfaceId: pageId })?.components.get(nodeId)?.props.action;
    // A saved page may request an opaque host action. It cannot run a local function-call action.
    if (!isHostAction(action)) return;
    const result = interpreter.buildAction({ surfaceId: pageId, componentId: nodeId });
    if (!result.ok || result.kind !== 'agent' || !('action' in result.message)) return;
    const { name: actionId, context } = result.message.action;
    dispatch({ pageId, nodeId, actionId, context });
  };
}

function renderProps({ interpreter, props, interactive }: {
  interpreter: A2uiInterpreter; props: ViewCanvasProps; interactive: boolean;
}): CanvasRenderProps {
  const { pageId, document, ports } = props;
  const nodes = new Map(document.nodes.map(node => [node.id, node]));
  const decorate = (id: string, content: ReactNode): ReactNode => {
    const node = nodes.get(id);
    return node && ports.decorate ? ports.decorate({ node, content }) : content;
  };
  return {
    interpreter, surfaceId: pageId, interactive, decorate,
    onAction: actionPort({ interpreter, pageId, dispatch: interactive ? ports.dispatchAction : undefined }),
  };
}

const ISSUE_MESSAGES: Readonly<Record<CanvasIssue['code'], string>> = {
  'invalid-document': 'This page is not a valid Canvas document.',
  'catalog-mismatch': 'This page does not match the active component catalog.',
  'duplicate-id': 'This page contains a duplicate component ID.',
  'missing-root': 'This page has no root component.',
  'missing-child': 'The page refers to a missing child component.',
  'cycle': 'A component refers back to one of its containers.',
  'multiple-parents': 'A component belongs to more than one container.',
  'unreachable-node': 'A component is outside the page tree.',
  'tree-too-deep': 'The page has too many nested components.',
  'unknown-component': 'The catalog does not recognize a component on this page.',
  'invalid-child-slot': 'A component has an invalid child slot.',
  'invalid-props': 'A component has invalid properties.',
  'invalid-data-model': 'The resolved data is not a JSON object.',
  'conflict': 'The page has conflicting revisions.',
  'invalid-edit': 'The requested page edit is invalid.',
  'invalid-binding': 'The page contains an invalid data binding.',
};

function renderFailure({ props, issue }: { props: ViewCanvasProps; issue: CanvasIssue }): ReactNode {
  if (props.renderFailure) return props.renderFailure(issue);
  return props.fallback ?? <p role="alert">{ISSUE_MESSAGES[issue.code]}</p>;
}

function liveModel({ mode, resolvedData, ports, pageId, document }: ViewCanvasProps): CanvasJsonObject | undefined {
  // Preview only reads its saved fixture. It never invokes live data resolution or action ports.
  if (mode === 'preview') return undefined;
  return resolvedData === undefined ? ports.resolveData?.({ pageId, document }) : resolvedData;
}

export function ViewCanvas(props: ViewCanvasProps): ReactNode {
  const { pageId, document, ports, mode = 'live' } = props;
  const dataModel = liveModel(props);
  const surface = useMemo(() => prepareSurface({ pageId, document, ports, mode, dataModel }), [pageId, document, ports, mode, dataModel]);
  if (!surface.ok) return renderFailure({ props, issue: surface.issue });
  const interactive = mode !== 'preview';
  const content = ports.render(renderProps({ interpreter: surface.interpreter, props, interactive }));
  // React 18 does not serialize the boolean inert attribute. Setting it on the mounted element
  // left SSR interactive, so emit a string on 18 and a boolean on 19.
  const className = 'jini-canvas-view';
  return interactive ? <div className={className}>{content}</div>
    : createElement('div', { className, inert: reactVersion.startsWith('18.') ? '' : true }, content);
}
