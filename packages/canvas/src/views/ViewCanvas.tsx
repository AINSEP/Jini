import { createA2uiInterpreter, type A2uiInterpreter } from '@jini-ai/protocol/a2ui';
import { useMemo, type ReactNode } from 'react';
import { compileCanvas, type CanvasDocument } from './core/index.js';
import type { CanvasRenderProps, CanvasViewPorts } from './ports.js';

export interface ViewCanvasProps {
  readonly pageId: string;
  readonly document: CanvasDocument;
  readonly ports: CanvasViewPorts;
  readonly mode?: 'live' | 'preview';
  readonly fallback?: ReactNode;
}

function prepareSurface({ pageId, document, ports, mode }: ViewCanvasProps): A2uiInterpreter | undefined {
  // Preview only reads its saved fixture. It never invokes live data resolution or action ports.
  const dataModel = mode === 'preview' ? undefined : ports.resolveData?.({ pageId, document });
  const result = compileCanvas({ value: document, catalog: ports.catalog, surfaceId: pageId },
    dataModel === undefined ? {} : { dataModel });
  if (!result.ok) return undefined;
  const interpreter = createA2uiInterpreter({ catalog: ports.catalog.runtime, clock: ports.clock, ids: ports.ids });
  for (const raw of result.messages) {
    const applied = interpreter.applyAgentMessage({ raw });
    if (applied.rendererMessages.length || applied.unattributedViolation) return undefined;
  }
  return interpreter;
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

export function ViewCanvas(props: ViewCanvasProps): ReactNode {
  const { pageId, document, ports, mode, fallback } = props;
  const interpreter = useMemo(() => prepareSurface({ pageId, document, ports, ...(mode ? { mode } : {}) }), [pageId, document, ports, mode]);
  if (!interpreter) return fallback ?? <p role="alert">This page does not match the active component catalog.</p>;
  const interactive = mode !== 'preview';
  const content = ports.render(renderProps({ interpreter, props, interactive }));
  // React 18 does not serialize the boolean inert attribute; set it on the mounted element.
  return <div ref={element => { element?.toggleAttribute('inert', !interactive); }}>{content}</div>;
}
