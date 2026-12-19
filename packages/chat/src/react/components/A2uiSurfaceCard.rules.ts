import { a2uiLayoutStyle, writeNumericBinding, type ComponentInstance, type UpdateDataModelMessage } from '@jini-ai/protocol/a2ui';
import type { ChangeEvent } from 'react';
import { createElement, type ComponentType, type ReactNode } from 'react';
import { parseDynamicValue, type A2uiInterpreter } from '@jini-ai/protocol/a2ui';
import { interpolate, type useT } from '../hooks/context.js';
import type { RenderComponentProps } from './A2uiSurfaceCard.hooks.js';

export type A2uiCardNodeProps = RenderComponentProps & { t?: ReturnType<typeof useT> };

/** Resolve dynamic text and explicit child IDs for the card's renderer. */
export function createA2uiCardNodeHelpers({ interpreter, surfaceId, childProps, renderNode: Node }: {
  interpreter: A2uiInterpreter; surfaceId: string; childProps: Omit<A2uiCardNodeProps, 'componentId'>;
  renderNode: ComponentType<A2uiCardNodeProps>;
}, _options = {}) {
  const t = childProps.t ?? interpolate;

  function resolveText(value: unknown): string {
    // Text props already passed the catalog schema. Parsing preserves that wire type at this
    // Record<string, unknown> boundary without asserting a shape the compiler cannot verify.
    const parsed = parseDynamicValue({ value });
    if (!parsed.ok) throw new Error(parsed.error);
    const result = interpreter.resolve({ surfaceId, value: parsed.value });
    if (!result.ok) return t('⚠ unresolved ({reason})', { reason: result.reason });
    return typeof result.value === 'string' ? result.value : JSON.stringify(result.value);
  }

  function renderChildList(children: unknown): ReactNode {
    if (Array.isArray(children)) {
      return children.map((childId) => createElement(Node, { key: String(childId), componentId: String(childId), ...childProps }));
    }
    return createElement('span', { className: 'a2ui-placeholder', 'data-a2ui-status': 'unimplemented-template-list' },
      t('⚠ dynamic (template) child lists are not implemented by this port'));
  }

  return { resolveText, renderChildList };
}

interface PrimitiveProps {
  allowImageUrl?: RenderComponentProps['allowImageUrl'];
  t?: A2uiCardNodeProps['t'];
  component: ComponentInstance; componentId: string; interpreter: A2uiInterpreter; surfaceId: string;
  resolveText: (value: unknown) => string; renderChildList: (value: unknown) => ReactNode;
  renderChild: (id: string) => ReactNode; onAction: (id: string) => void;
  onDataModelChange?: (message: UpdateDataModelMessage) => void;
}

/** Numeric fields write only to existing bound values; scripts and tool execution are excluded. */
function renderNumericField({ component, interpreter, surfaceId, resolveText, onDataModelChange }: PrimitiveProps, _options = {}): ReactNode {
  if (component.props.variant !== 'number') return undefined;
  const onChange = (event: ChangeEvent<HTMLInputElement>) => {
    const result = writeNumericBinding({ interpreter, surfaceId, binding: component.props.value, value: event.currentTarget.value },
      onDataModelChange ? { onChange: onDataModelChange } : {});
    event.currentTarget.setCustomValidity(result.ok ? '' : result.reason);
    if (!result.ok) event.currentTarget.reportValidity();
  };
  return createElement('label', {}, resolveText(component.props.label), createElement('input', {
    type: 'number', step: 'any', value: component.props.value === undefined ? '' : resolveText(component.props.value), onChange,
  }));
}

function imageString({ value, interpreter, surfaceId }: {
  value: unknown; interpreter: A2uiInterpreter; surfaceId: string;
}): string | undefined {
  const parsed = parseDynamicValue({ value });
  if (!parsed.ok) return undefined;
  const resolved = interpreter.resolve({ surfaceId, value: parsed.value });
  return resolved.ok && typeof resolved.value === 'string' ? resolved.value : undefined;
}

function renderImage({ component, componentId, interpreter, surfaceId, allowImageUrl, t = interpolate }: PrimitiveProps): ReactNode {
  const { url, description, fit, variant } = component.props;
  const src = imageString({ value: url, interpreter, surfaceId });
  const attributes = { 'data-a2ui-component-id': componentId };
  // Only the host can decide if loading a resolved URL is appropriate for this chat.
  if (!src || allowImageUrl?.({ url: src, surfaceId }) !== true) {
    return createElement('span', { ...attributes, className: 'a2ui-placeholder', 'data-a2ui-status': 'image-refused' },
      t('Image unavailable'));
  }
  const alt = imageString({ value: description, interpreter, surfaceId }) ?? '';
  return createElement('img', {
    ...attributes, src, alt, referrerPolicy: 'no-referrer',
    className: `a2ui-image a2ui-image-${String(variant)}`,
    style: { maxWidth: '100%', objectFit: fit === 'scaleDown' ? 'scale-down' : fit },
  });
}

/** Shared basic-node rendering decisions stay below the host's registry fallback. */
export function renderA2uiPrimitive(props: PrimitiveProps, _options = {}): ReactNode {
  const { component, componentId, resolveText, renderChildList, renderChild, onAction } = props;
  const attributes = { 'data-a2ui-component-id': componentId };
  switch (component.component) {
    case 'Image': return renderImage(props);
    case 'TextField': return renderNumericField(props);
    case 'Text': return createElement('span', { ...attributes, className: `a2ui-text a2ui-text-${String(component.props.variant)}` }, resolveText(component.props.text));
    case 'Column':
    case 'Row': {
      const direction = component.component === 'Row' ? 'row' : 'column';
      const style = a2uiLayoutStyle({ direction, align: component.props.align, justify: component.props.justify });
      return createElement('div', { ...attributes, className: `a2ui-${direction}`, style }, renderChildList(component.props.children));
    }
    case 'Card': return createElement('div', { ...attributes, className: 'a2ui-card' }, renderChild(String(component.props.child)));
    case 'Button': return createElement('button', { ...attributes, type: 'button', className: `a2ui-button a2ui-button-${String(component.props.variant)}`,
      onClick: () => onAction(componentId) }, renderChild(String(component.props.child)));
    default: return undefined;
  }
}
