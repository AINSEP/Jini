import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { CanvasLayoutChild, CanvasLayoutContainer, CanvasLayoutEntry, CanvasScreenLayout } from '../contracts.js';
import type { DesignCommandInput } from '../schemas.js';

type LayoutRead = DesignCommandInput<'design.screen.layout'>;
type LayoutWrite = DesignCommandInput<'design.screen.setLayout'>;
type Selection = Pick<LayoutWrite, 'boardId' | 'screenId' | 'handle'> & { readonly revision: number };
type Options = { readonly signal: AbortSignal };

const modes = ['', 'none', 'stack', 'grid'] as const;
const sizes = ['', 'hug', 'fill', 'fixed'] as const;
const directions = ['row', 'column'] as const;
const alignments = ['stretch', 'start', 'center', 'end'] as const;
const justifications = ['start', 'center', 'end', 'space-between'] as const;
const bounds = ['x', 'y', 'width', 'height'] as const;

type Choice = typeof modes[number] | typeof sizes[number] | typeof directions[number]
  | typeof alignments[number] | typeof justifications[number];
type NumberField = 'columns' | 'rows' | 'gap' | 'padding' | 'width' | 'height';

export interface LayoutPanelProps {
  readonly selection: Selection | null;
  readonly readLayout: (input: LayoutRead, options: Options) => Promise<CanvasScreenLayout>;
  readonly setLayout: (input: LayoutWrite, options: Options) => Promise<{ readonly revision: number }>;
  readonly onSaved: (result: { readonly revision: number }) => void;
  readonly labels: {
    readonly title: string;
    readonly emptySelection: string;
    readonly reading: string;
    readonly saving: string;
    readonly readFailure: string;
    readonly writeFailure: string;
    readonly retry: string;
    readonly apply: string;
    readonly container: string;
    readonly child: string;
    readonly direction: string;
    readonly wrap: string;
    readonly align: string;
    readonly justify: string;
    readonly authored: string;
    readonly measurements: string;
    readonly measurementsUnavailable: string;
    readonly choices: Readonly<Record<Exclude<Choice, ''>, string>> & { readonly unchanged: string };
    readonly fields: Readonly<Record<NumberField | typeof bounds[number], string>>;
  };
}

type Labels = LayoutPanelProps['labels'];

function Select<T extends Choice>({ name, label, values, labels, change }: {
  name: string; label: string; values: readonly T[]; labels: Labels; change?: (value: T) => void;
}) {
  const [value, setValue] = useState(values[0]);
  return <label>{label}
    <select name={name} value={value} onChange={event => {
      const next = event.currentTarget.value as T;
      setValue(next);
      change?.(next);
    }}>
      {values.map(option => <option key={option} value={option}>
        {option ? labels.choices[option as Exclude<Choice, ''>] : labels.choices.unchanged}
      </option>)}
    </select>
  </label>;
}

function NumberInput({ name, labels, tracks = false, required = false, initial = '' }: {
  name: NumberField; labels: Labels; tracks?: boolean; required?: boolean; initial?: string;
}) {
  const [value, setValue] = useState(initial);
  return <label>{labels.fields[name]}
    <input type="number" name={name} min={tracks ? 1 : 0} max={tracks ? 24 : 9999}
      step={1} required={required} value={value} onChange={event => setValue(event.currentTarget.value)} />
  </label>;
}

function Wrap({ label }: { label: string }) {
  const [checked, setChecked] = useState(false);
  return <label><input name="wrap" type="checkbox" checked={checked}
    onChange={event => setChecked(event.currentTarget.checked)} />{label}</label>;
}

function ContainerFields({ mode, labels }: { mode: typeof modes[number]; labels: Labels }) {
  // Reset and untouched modes own no additional fields.
  if (mode === '' || mode === 'none') return null;
  return <>
    {mode === 'stack' ? <>
      <Select name="direction" label={labels.direction} values={directions} labels={labels} />
      <Wrap label={labels.wrap} />
    </> : <>
      <NumberInput name="columns" labels={labels} tracks required initial="2" />
      <NumberInput name="rows" labels={labels} tracks />
    </>}
    <NumberInput name="gap" labels={labels} />
    <NumberInput name="padding" labels={labels} />
    <Select name="align" label={labels.align} values={alignments} labels={labels} />
    <Select name="justify" label={labels.justify} values={justifications} labels={labels} />
  </>;
}

function optionalNumber(data: FormData, name: NumberField) {
  const value = data.get(name);
  return value ? { [name]: Number(value) } : {};
}

function containerValue(data: FormData, mode: Exclude<typeof modes[number], ''>): CanvasLayoutContainer {
  // The reset shape cannot carry spacing or track fields.
  if (mode === 'none') return { mode };
  const spacing = {
    ...optionalNumber(data, 'gap'), ...optionalNumber(data, 'padding'),
    align: data.get('align') as typeof alignments[number],
    justify: data.get('justify') as typeof justifications[number],
  };
  return mode === 'stack' ? { ...spacing, mode, direction: data.get('direction') as typeof directions[number], wrap: data.has('wrap') }
    : { ...spacing, mode, columns: Number(data.get('columns')), ...optionalNumber(data, 'rows') };
}

function childValue(data: FormData, sizing: Exclude<typeof sizes[number], ''>): CanvasLayoutChild {
  // Pixel dimensions only belong to fixed sizing.
  return sizing === 'fixed' ? { sizing, width: Number(data.get('width')), height: Number(data.get('height')) } : { sizing };
}

function Readback({ entry, labels }: { entry: CanvasLayoutEntry; labels: Labels }) {
  const { box, declarations } = entry;
  return <>
    <h4>{labels.authored}</h4>
    <ul>{declarations.map(({ property, value, important }, index) =>
      <li key={index}><code>{property}: {value}{important ? ' !important' : ''}</code></li>)}</ul>
    <h4>{labels.measurements}</h4>
    {box ? <ul>{bounds.map(name => <li key={name}>{labels.fields[name]} {box[name]} px</li>)}</ul>
      : <p>{labels.measurementsUnavailable}</p>}
  </>;
}

type ReadState = { revision: number; entry: CanvasLayoutEntry | undefined } | null;

function useLayoutRead({ boardId, screenId, handle, revision }: Selection, readLayout: LayoutPanelProps['readLayout']) {
  const [read, setRead] = useState<ReadState>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setRead(null);
    void (async () => {
      try {
        const result = await readLayout({ boardId, screenId, handle }, { signal });
        // Cancellation alone cannot fence a callback that ignores its signal.
        if (signal.aborted) return;
        const [entry] = result.entries;
        const matches = result.revision === revision && result.entries.length === 1 && entry?.handle === handle;
        setRead({ revision, entry: matches ? entry : undefined });
      } catch {
        // Aborted selections cannot publish errors into the current panel.
        if (!signal.aborted) setRead({ revision, entry: undefined });
      }
    })();
    return () => controller.abort();
  }, [boardId, screenId, handle, revision, readLayout, attempt]);
  return {
    read: read?.revision === revision ? read : null,
    retry: () => setAttempt(current => current + 1),
  };
}

function useLayoutWrite(setLayout: LayoutPanelProps['setLayout'], onSaved: LayoutPanelProps['onSaved']) {
  const active = useRef<AbortController | null>(null);
  const [status, setStatus] = useState<'idle' | 'saving' | 'failed'>('idle');
  const [savedRevision, setSavedRevision] = useState(-1);
  useEffect(() => () => active.current?.abort(), []);

  async function save(input: LayoutWrite, clear: () => void) {
    // Native submission can be re-entered before React disables the fieldset.
    if (active.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setStatus('saving');
    try {
      const result = await setLayout(input, { signal });
      // A completion for a deselected element must never reset the new selection.
      if (signal.aborted) return;
      setSavedRevision(result.revision);
      clear();
      setStatus('idle');
      onSaved(result);
    } catch {
      // Keep the form mounted on failure so the draft survives a conflict.
      if (!signal.aborted) setStatus('failed');
    } finally {
      active.current = null;
    }
  }

  return { save, status, savedRevision };
}

function LayoutReadStatus({ read, labels, retry }: { read: ReadState; labels: Labels; retry: () => void }) {
  // Pending and failed reads have no verified entry to show.
  if (!read) return <p role="status">{labels.reading}</p>;
  if (read.entry) return <Readback entry={read.entry} labels={labels} />;
  return <><p role="alert">{labels.readFailure}</p><button type="button" onClick={retry}>{labels.retry}</button></>;
}

function ChildSizeFields({ sizing, labels }: { sizing: typeof sizes[number]; labels: Labels }) {
  return sizing === 'fixed' && <>
    <NumberInput name="width" labels={labels} required />
    <NumberInput name="height" labels={labels} required />
  </>;
}

function LayoutEditor({
  selection, labels, readLayout, setLayout, onSaved, useLayoutReadHook = useLayoutRead, useLayoutWriteHook = useLayoutWrite,
}: LayoutPanelProps & {
  selection: Selection;
  useLayoutReadHook?: typeof useLayoutRead;
  useLayoutWriteHook?: typeof useLayoutWrite;
}) {
  const { boardId, screenId, handle, revision } = selection;
  const { read, retry } = useLayoutReadHook(selection, readLayout);
  const { save, status, savedRevision } = useLayoutWriteHook(setLayout, onSaved);
  const [mode, setMode] = useState<typeof modes[number]>('');
  const [sizing, setSizing] = useState<typeof sizes[number]>('');
  const [formKey, setFormKey] = useState(0);
  const saving = status === 'saving';
  const waitingForHost = revision < savedRevision;
  const canEdit = Boolean(read?.entry) && !saving && !waitingForHost;
  const hasDraft = Boolean(mode || sizing);

  function clear() {
    setMode('');
    setSizing('');
    setFormKey(key => key + 1);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // Only submit a nonempty patch against a read verified at the host's current revision.
    if (!canEdit || !hasDraft) return;
    const data = new FormData(event.currentTarget);
    const address = { boardId, screenId, handle, expectedRevision: revision };
    const child = sizing ? { child: childValue(data, sizing) } : {};
    // Omit the container entirely for child-only edits so their display stays authored.
    if (mode) {
      void save({ ...address, ...child, container: containerValue(data, mode) }, clear);
      return;
    }
    // With a nonempty draft and unchanged container, sizing is the only edit.
    if (sizing) void save({ ...address, child: childValue(data, sizing) }, clear);
  }

  return <>
    <LayoutReadStatus read={waitingForHost ? null : read} labels={labels} retry={retry} />
    {saving && <p role="status">{labels.saving}</p>}
    {status === 'failed' && <p role="alert">{labels.writeFailure}</p>}
    <form key={formKey} onSubmit={submit}>
      <fieldset disabled={!canEdit}>
        <Select name="mode" label={labels.container} values={modes} labels={labels} change={setMode} />
        {/* Mode-specific controls unmount while shared spacing stays in the draft. */}
        <ContainerFields mode={mode} labels={labels} />
        <Select name="sizing" label={labels.child} values={sizes} labels={labels} change={setSizing} />
        <ChildSizeFields sizing={sizing} labels={labels} />
        <button type="submit" disabled={!hasDraft}>{labels.apply}</button>
      </fieldset>
    </form>
  </>;
}

/** Edit the host's selected element through revision-fenced layout commands. */
export function LayoutPanel(props: LayoutPanelProps) {
  const { selection, labels } = props;
  return <section aria-label={labels.title}>
    <h3>{labels.title}</h3>
    {/* Key by address so revisions of the same element retain a failed draft. */}
    {selection ? <LayoutEditor key={JSON.stringify([selection.boardId, selection.screenId, selection.handle])}
      {...props} selection={selection} /> : <p>{labels.emptySelection}</p>}
  </section>;
}
