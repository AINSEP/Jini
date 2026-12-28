import { useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  SchemaForm, hasUnparsedInput, type SchemaBindingPort, type SchemaPath, type SchemaTranslate, type SchemaValue,
} from '../settings-form/index.js';
import type { CanvasCatalog, CanvasJsonObject } from './core/index.js';
import { canvasPropsProblems, canvasPropsSchema } from './core/props-schema.js';
import { useBindingDetails } from './binding-details-draft.js';
import type { CanvasBindingDetailsPort, CanvasDataOptions, CanvasSchemaFor, CanvasSettingsProps } from './ports.js';
import { acceptsBinding, dataModelOptions, mergeTouched, setAt, touch, type PropsEdit } from './props-draft.js';

export interface CanvasNodeSettingsProps extends CanvasSettingsProps {
  readonly catalog: CanvasCatalog;
  /** Data a property can bind to. Omit to offer the page's own data model. */
  readonly dataOptions?: CanvasDataOptions | undefined;
  /** Lets a person edit a binding's refresh, selector and arguments. */
  readonly bindingDetails?: CanvasBindingDetailsPort | undefined;
  readonly schemaFor?: CanvasSchemaFor | undefined;
  readonly translate?: SchemaTranslate | undefined;
}

const plain: SchemaTranslate = text => text;

/** The person's changes over the latest node, and the binding port that stores `{ path }` in its props. */
function usePropsEdit({ document, node, dataOptions, bindingDetails }: CanvasNodeSettingsProps) {
  const [edit, setEdit] = useState<PropsEdit>(() => ({ draft: node.props, touched: new Map() }));
  const value = mergeTouched(node.props, edit);
  const change = (next: SchemaValue, { path }: { path: SchemaPath }): void => setEdit(current => touch(current, next, path));
  const details = useBindingDetails({ port: bindingDetails, document, node, value });
  const bindings: SchemaBindingPort = {
    read: details.read,
    ...details.editing,
    list: input => dataOptions ? dataOptions({ ...input, document, node }) : dataModelOptions(document.dataModel),
    write: ({ path, option }) => change(setAt(value, path, option ? { path: option.path } : undefined) as SchemaValue, { path }),
    accepts: ({ schema }) => acceptsBinding(schema),
  };
  return { value, change, bindings, saveDetails: details.save };
}

/** Edits one component's label and properties as fields. Applying sends only what the person changed. */
export function CanvasNodeSettings({ usePropsEditHook = usePropsEdit, ...props }: CanvasNodeSettingsProps & {
  usePropsEditHook?: typeof usePropsEdit;
}): ReactNode {
  const { catalog, document, node, apply, close, schemaFor, translate: t = plain } = props;
  const { value, change, bindings, saveDetails } = usePropsEditHook(props);
  const [label, setLabel] = useState<string>();
  const [unparsed, setUnparsed] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const described = useMemo(() => canvasPropsSchema({ catalog, component: node.component }), [catalog, node.component]);
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const blocked = hasUnparsedInput({ element: form.current! });
    setUnparsed(blocked);
    if (blocked) return;
    const nextLabel = label ?? node.label;
    const edit = { kind: 'configure' as const, id: node.id, props: value as CanvasJsonObject, ...(nextLabel ? { label: nextLabel } : {}) };
    if (!apply(edit)) return;
    saveDetails();
    close();
  };
  return <form ref={form} className="jini-canvas-settings" onSubmit={submit} noValidate>
    <label>{t('Component label')} <input name="label" value={label ?? node.label ?? ''}
      onChange={event => setLabel(event.currentTarget.value)} /></label>
    {described ? <SchemaForm schema={described.schema} hidden={described.hidden} value={value} onChange={change}
      bindings={bindings} translate={t} allEdits schemaFor={schemaFor && (input => schemaFor({ ...input, node }))}
      validate={next => canvasPropsProblems({ catalog, document, node, props: next })} />
      : <p role="alert">{t('This component is not in the catalog (unknown-component).')}</p>}
    {unparsed && <p role="alert">{t('Fix the JSON that does not parse before applying.')}</p>}
    <button type="submit" disabled={!described}>{t('Apply settings')}</button>
    <button type="button" onClick={close}>{t('Close settings')}</button>
  </form>;
}
