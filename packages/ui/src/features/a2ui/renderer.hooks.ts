import { writeNumericBinding, type ComponentInstance, type UpdateDataModelMessage } from '@jini-ai/protocol/a2ui';
import type { ChangeEvent } from 'react';
import { createElement, type ComponentType, type CSSProperties, type ReactNode } from 'react';
import type { A2uiInterpreter } from '@jini-ai/protocol/a2ui';
import type { NodeProps } from './renderer.js';

/** Resolve this node's text values and render explicit child IDs. */
export function createA2uiNodeHelpers({ interpreter, surfaceId, childProps, renderNode: Node }: {
  interpreter: A2uiInterpreter;
  surfaceId: string;
  childProps: Omit<NodeProps, 'componentId'>;
  renderNode: ComponentType<NodeProps>;
}, _options = {}) {
  function resolveText(value: unknown): string {
    const result = interpreter.resolve({ surfaceId, value: value as Parameters<A2uiInterpreter['resolve']>[0]['value'] });
    if (!result.ok) return `⚠ unresolved (${result.reason})`;
    return typeof result.value === 'string' ? result.value : JSON.stringify(result.value);
  }
  function renderChildList(children: unknown): ReactNode {
    if (Array.isArray(children)) {
      return children.map((childId) => createElement(Node, { key: String(childId), componentId: String(childId), ...childProps }));
    }
    return createElement('span', { className: 'a2ui-placeholder', 'data-a2ui-status': 'unimplemented-template-list' },
      '⚠ dynamic (template) child lists are not implemented by this port');
  }
  return { resolveText, renderChildList };
}

/** Dispatch only actions declared on a component in the selected surface. */
export function createA2uiActionHandler({ interpreter, surfaceId }: { interpreter: A2uiInterpreter; surfaceId: string }, _options = {}) {
  return (componentId: string) => {
    const component = interpreter.getSurface({ surfaceId })?.components.get(componentId);
    if (component?.props.action !== undefined) interpreter.buildAction({ surfaceId, componentId });
  };
}

interface PrimitiveProps {
  component: ComponentInstance; componentId: string; interpreter: A2uiInterpreter; surfaceId: string;
  resolveText: (value: unknown) => string; renderChildList: (value: unknown) => ReactNode;
  renderChild: (id: string) => ReactNode; onAction: (id: string) => void;
  onDataModelChange?: (message: UpdateDataModelMessage) => void;
  interactive?: boolean;
}

/** Numeric fields write only to existing bound values; scripts and tool execution are excluded. */
function renderNumericField({ component, interpreter, surfaceId, resolveText, onDataModelChange, interactive }: PrimitiveProps, _options = {}): ReactNode {
  if (component.props.variant !== 'number') return undefined;
  const onChange = (event: ChangeEvent<HTMLInputElement>) => {
    const result = writeNumericBinding({ interpreter, surfaceId, binding: component.props.value, value: event.currentTarget.value },
      onDataModelChange ? { onChange: onDataModelChange } : {});
    event.currentTarget.setCustomValidity(result.ok ? '' : result.reason);
    if (!result.ok) event.currentTarget.reportValidity();
  };
  return createElement('label', {}, resolveText(component.props.label), createElement('input', {
    type: 'number', step: 'any', value: component.props.value === undefined ? '' : resolveText(component.props.value), readOnly: interactive === false, ...(interactive === false ? {} : { onChange }),
  }));
}

function flexAlignment(value: unknown): CSSProperties['justifyContent'] {
  switch (value) {
    case 'start': return 'flex-start';
    case 'end': return 'flex-end';
    case 'center': return 'center';
    case 'stretch': return 'stretch';
    case 'spaceBetween': return 'space-between';
    case 'spaceAround': return 'space-around';
    case 'spaceEvenly': return 'space-evenly';
    default: return undefined;
  }
}

function renderLayout({ component, componentId, renderChildList }: PrimitiveProps): ReactNode {
  const isRow = component.component === 'Row';
  // Layout ships with the renderer. Hosts can bundle or server-render it without importing example CSS.
  const style: CSSProperties = {
    display: 'flex', flexDirection: isRow ? 'row' : 'column',
    alignItems: flexAlignment(component.props.align), justifyContent: flexAlignment(component.props.justify),
  };
  return createElement('div', {
    'data-a2ui-component-id': componentId, className: isRow ? 'a2ui-row' : 'a2ui-column', style,
  }, renderChildList(component.props.children));
}

/** Shared basic-node rendering decisions stay below the host's registry fallback. */
export function renderA2uiPrimitive(props: PrimitiveProps, _options = {}): ReactNode {
  const { component, componentId, resolveText, renderChild, onAction } = props;
  const attributes = { 'data-a2ui-component-id': componentId };
  switch (component.component) {
    case 'TextField': return renderNumericField(props);
    case 'Text': return createElement('span', { ...attributes, className: `a2ui-text a2ui-text-${String(component.props.variant)}` }, resolveText(component.props.text));
    case 'Column':
    case 'Row': return renderLayout(props);
    case 'Card': return createElement('div', { ...attributes, className: 'a2ui-card' }, renderChild(String(component.props.child)));
    case 'Button': return createElement('button', { ...attributes, type: 'button', className: `a2ui-button a2ui-button-${String(component.props.variant)}`,
      onClick: () => onAction(componentId) }, renderChild(String(component.props.child)));
    default: return undefined;
  }
}
