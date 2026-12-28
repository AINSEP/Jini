import { useState } from 'react';
import type { SchemaBindingDetails, SchemaBindingPort, SchemaPath } from '../settings-form/index.js';
import type { CanvasDocument, CanvasNode } from './core/index.js';
import type { CanvasBindingDetailsPort } from './ports.js';
import { bindingAt, getAt } from './props-draft.js';

interface Pending { readonly path: SchemaPath; readonly data: string; readonly details: SchemaBindingDetails }

/** Binding details the person changed, held until Apply like every other setting. */
export function useBindingDetails({ port, document, node, value }: {
  port: CanvasBindingDetailsPort | undefined; document: CanvasDocument; node: CanvasNode; value: unknown;
}) {
  const [pending, setPending] = useState<ReadonlyMap<string, Pending>>(() => new Map());
  const at = (path: SchemaPath) => {
    const binding = bindingAt(getAt(value, path));
    return binding && { document, node, path, binding };
  };
  const read = ({ path }: { path: SchemaPath }) => {
    const bound = at(path);
    if (!bound) return null;
    const changed = pending.get(JSON.stringify(path));
    // Details typed for other data do not carry over to a newly picked one.
    const details = changed?.data === bound.binding.path ? changed.details : port?.read(bound);
    return { ...details, ...bound.binding };
  };
  const editing: Pick<SchemaBindingPort, 'update' | 'detailsSchema'> = port ? {
    update: ({ path, details }) => {
      const data = at(path)!.binding.path;
      setPending(current => new Map(current).set(JSON.stringify(path), { path, data, details }));
    },
    detailsSchema: ({ path }) => port.schema?.(at(path)!),
  } : {};
  const save = (): void => {
    for (const { path, data, details } of pending.values()) {
      const bound = at(path);
      if (bound?.binding.path === data) port!.write({ ...bound, details });
    }
  };
  return { read, editing, save };
}
