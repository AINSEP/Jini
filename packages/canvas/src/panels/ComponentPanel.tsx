import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { CanvasInputError } from '../commands/input.js';
import { swapRenderer } from '../commands/swap.js';
import { sameVariant } from '../commands/variant.js';
import type { CanvasComponent, CanvasComponentPropertyType, CanvasInstance, CanvasSnapshot, CanvasVariantKey } from '../contracts.js';
import type { CanvasHtmlPort } from '../ports.js';
import type { DesignCommandInput } from '../schemas.js';

type Commands = {
  [Tool in 'design.component.setProps' | 'design.component.resetProps' | 'design.component.setVariant' | 'design.component.detach']:
    { toolId: Tool; input: DesignCommandInput<Tool> };
};
type Write = Commands[keyof Commands];
type Address = Pick<Write['input'], 'boardId' | 'screenId' | 'handle' | 'expectedRevision'>;
type Result = { readonly revision: number };

export interface ComponentPanelProps {
  readonly board: CanvasSnapshot;
  readonly selection: Pick<Address, 'screenId' | 'handle'> | null;
  readonly html?: CanvasHtmlPort;
  readonly execute: (command: Write, options: { readonly signal: AbortSignal }) => Promise<Result>;
  readonly onSaved: (result: Result) => void;
  readonly labels: Readonly<Record<
    'title' | 'emptySelection' | 'unbound' | 'inherited' | 'explicit' | 'true' | 'false'
    | 'variant' | 'base' | 'unavailableCombination' | 'apply' | 'reset' | 'detach' | 'saving' | 'writeFailure', string>>;
}

type Labels = ComponentPanelProps['labels'];

function swapTargets(board: CanvasSnapshot, owner: CanvasComponent, html?: CanvasHtmlPort) {
  const name = Object.keys(owner.properties ?? {}).find(key => owner.properties?.[key] === 'swap');
  // Without a swap slot or the host's HTML analysis, there are no verified candidates.
  if (name === undefined || !html) return [];
  const render = swapRenderer(board, html);
  return board.components.filter(target => {
    try {
      render(owner, name, target.id);
      return true;
    } catch (error) {
      // A definition rejected by the writer cannot be offered by the panel.
      if (error instanceof CanvasInputError) return false;
      throw error;
    }
  }).map(target => target.id);
}

function VariantFields({ component, selected, labels, save }: {
  component: CanvasComponent; selected: CanvasVariantKey | undefined; labels: Labels; save: (key: CanvasVariantKey | null) => void;
}) {
  const rows = component.variants ?? [];
  const [key, setKey] = useState(selected ?? rows[0]?.key ?? {});
  // Legacy definitions and definitions without a matrix have no variant controls.
  if (!rows.length) return null;
  const matches = rows.filter(row => sameVariant(row.key, key));
  const valid = matches.length === 1;
  return <fieldset>
    <legend>{labels.variant}</legend>
    {Object.keys(rows[0]!.key).sort().map(axis => <label key={axis}>{axis}
      <select value={key[axis]} onChange={event => setKey({ ...key, [axis]: event.currentTarget.value })}>
        {[...new Set(rows.map(row => row.key[axis]))].map(choice => <option key={choice}>{choice}</option>)}
      </select>
    </label>)}
    {!valid && <p role="status">{labels.unavailableCombination}</p>}
    <button type="button" disabled={!valid || sameVariant(selected, key)}
      onClick={() => save(key)}>{labels.apply}</button>
    <button type="button" disabled={selected === undefined} onClick={() => save(null)}>{labels.base}</button>
  </fieldset>;
}

function PropertyInput({ name, type, value, targets, labels, set }: {
  name: string; type: CanvasComponentPropertyType; value: string | boolean | undefined;
  targets: readonly string[]; labels: Labels; set: (value: string | boolean) => void;
}) {
  const statusId = useId();
  const status = value === undefined ? labels.inherited : labels.explicit;
  const [draft, setDraft] = useState(typeof value === 'string' ? value : '');
  // Selects only expose actual choices. Inheritance is restored by the separate Reset action.
  if (type !== 'text') {
    const options = type === 'swap' ? targets.map(id => ({ id, label: id }))
      : [{ id: 'true', label: labels.true }, { id: 'false', label: labels.false }];
    const selected = options.some(option => option.id === value?.toString()) ? String(value) : '';
    return <label>{name}
      <select aria-describedby={statusId} disabled={!options.length} value={selected}
        onChange={event => set(type === 'boolean' ? event.currentTarget.value === 'true' : event.currentTarget.value)}>
        <option value="" disabled>{value === undefined ? labels.inherited : String(value)}</option>
        {options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
      </select>
      <span id={statusId}>{status}</span>
    </label>;
  }
  return <form onSubmit={event => { event.preventDefault(); set(draft); }}>
    <label>{name}<input aria-describedby={statusId} maxLength={16000} value={draft}
      onChange={event => setDraft(event.currentTarget.value)} /></label>
    <span id={statusId}>{status}</span>
    <button type="submit" disabled={draft === value}>{labels.apply}</button>
  </form>;
}

function PropertyFields({ instance, component, targets, labels, address, save }: {
  instance: CanvasInstance; component: CanvasComponent; targets: readonly string[];
  labels: Labels; address: Address; save: (command: Write) => void;
}) {
  return Object.entries(component.properties ?? {}).map(([name, type]) => {
    // Only own values override authored defaults, including literal false and empty text.
    const explicit = instance.props !== undefined && Object.hasOwn(instance.props, name);
    const value = explicit ? instance.props?.[name] : undefined;
    return <fieldset key={name}>
      <PropertyInput name={name} type={type} value={value} targets={targets} labels={labels}
        set={next => save({ toolId: 'design.component.setProps', input: { ...address, props: { [name]: next } } })} />
      <button type="button" disabled={!explicit} aria-label={labels.reset + ' ' + name}
        onClick={() => save({ toolId: 'design.component.resetProps', input: { ...address, names: [name] } })}>
        {labels.reset}
      </button>
    </fieldset>;
  });
}

function useWrite(execute: ComponentPanelProps['execute'], onSaved: ComponentPanelProps['onSaved']) {
  const active = useRef<AbortController | null>(null);
  const [status, setStatus] = useState<'idle' | 'saving' | 'failed' | 'saved'>('idle');
  const [pendingRevision, setPendingRevision] = useState(-1);
  useEffect(() => () => active.current?.abort(), []);

  async function save(command: Write) {
    // Events can re-enter before React applies the disabled fieldset.
    if (active.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setStatus('saving');
    try {
      const result = await execute(command, { signal });
      // A completion for a deselected instance must not update the host through this panel.
      if (signal.aborted) return;
      setPendingRevision(result.revision);
      setStatus('saved');
      onSaved(result);
    } catch {
      // Keep edits available for retry after a failed command.
      if (!signal.aborted) setStatus('failed');
    } finally {
      active.current = null;
    }
  }

  return { save, status, pendingRevision };
}

function ComponentEditor({ board, instance, component, html, labels, execute, onSaved, useWriteHook = useWrite }: ComponentPanelProps & {
  instance: CanvasInstance; component: CanvasComponent;
  useWriteHook?: typeof useWrite;
}) {
  const address = { boardId: board.id, screenId: instance.screenId, handle: instance.handle, expectedRevision: board.revision };
  const targets = useMemo(() => swapTargets(board, component, html), [board, component, html]);
  const { save, status, pendingRevision } = useWriteHook(execute, onSaved);
  const waiting = status === 'saving' || board.revision < pendingRevision;
  return <>
    {waiting && <p role="status">{labels.saving}</p>}
    {status === 'failed' && <p role="alert">{labels.writeFailure}</p>}
    <fieldset disabled={waiting} key={board.revision}>
      <legend>{component.id}</legend>
      <VariantFields component={component} selected={instance.variant} labels={labels}
        save={key => void save({ toolId: 'design.component.setVariant', input: { ...address, key } })} />
      <PropertyFields instance={instance} component={component} targets={targets} labels={labels} address={address}
        save={command => void save(command)} />
      <button type="button" onClick={() => void save({ toolId: 'design.component.detach', input: address })}>{labels.detach}</button>
    </fieldset>
  </>;
}

/** Edit the host's selected linked instance through revision-fenced component commands. */
export function ComponentPanel(props: ComponentPanelProps) {
  const { board, selection, labels } = props;
  const instance = board.instances.find(row => row.screenId === selection?.screenId && row.handle === selection.handle);
  const component = board.components.find(row => row.id === instance?.componentId);
  return <section aria-label={labels.title}>
    <h3>{labels.title}</h3>
    {instance && component ? <ComponentEditor {...props} instance={instance} component={component}
      key={JSON.stringify([board.id, instance.screenId, instance.handle, component.id])} />
      : <p>{selection ? labels.unbound : labels.emptySelection}</p>}
  </section>;
}
