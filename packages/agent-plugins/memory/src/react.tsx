import { useCallback, useEffect, useState } from 'react';
import type { ComponentType, ReactNode } from 'react';
import { NOTE_KINDS } from './index.js';
import { FieldsEditor, MemoryQueryControls, fieldDrafts, savedFields } from './field-ui.js';
import type { MemoryTidyReport } from './tidy.js';
import type {
  BrowseMemory, MemoryField, MemoryFieldDefinition, MemoryProcedure, MemoryRecord, MemoryRef, MemorySummary, SaveMemory,
} from './index.js';

type Result<T> = T | Promise<T>;

/** Browser transport supplied by the host. List and read may include soft-deleted records. */
export interface MemoryAdminApi {
  list(query: BrowseMemory): Result<readonly MemorySummary[]>;
  read(record: MemoryRef, options?: { includeDeleted: boolean }): Result<MemoryRecord>;
  listFields?(): Result<readonly MemoryFieldDefinition[]>;
  lastTidyReport?(): Result<MemoryTidyReport>;
  save(input: SaveMemory): Result<unknown>;
  delete(record: MemoryRef): Result<unknown>;
  restore(record: MemoryRef): Result<unknown>;
}

interface TextControlProps {
  readonly label: string;
  readonly value: string;
  readonly onValueChange: (change: { value: string }) => void;
  readonly disabled?: boolean;
  readonly required?: boolean;
}

/** The controls this page consumes from the host's admin screen kit. */
export interface MemoryAdminKit {
  readonly Button: ComponentType<{
    children?: ReactNode; onPress?: () => void; disabled?: boolean; pending?: boolean;
    variant?: 'primary' | 'danger'; type?: 'button' | 'submit';
  }>;
  readonly TextField: ComponentType<TextControlProps>;
  readonly TextArea: ComponentType<TextControlProps & { rows?: number }>;
  readonly Select: ComponentType<TextControlProps & { options: readonly { value: string; label: string }[] }>;
  readonly Notice: ComponentType<{ children: ReactNode; tone?: 'danger' }>;
  readonly Spinner: ComponentType<{ label: string }>;
}

const PAGE_SIZE = 25;
const KIND_OPTIONS = NOTE_KINDS.map(value => ({ value, label: value }));

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Could not complete the memory request.';
}

type LoadState<T> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; data: T };

function useLoad<T>(load: () => Result<T>, revision = 0): LoadState<T> {
  const [settled, setSettled] = useState<{ load: () => Result<T>; revision: number; state: LoadState<T> }>();
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(load).then(
      data => { if (active) setSettled({ load, revision, state: { status: 'ready', data } }); },
      error => { if (active) setSettled({ load, revision, state: { status: 'error', message: errorMessage(error) } }); },
    );
    return () => { active = false; };
  }, [load, revision]);
  // A request for different props must never render the previously selected record.
  return settled?.load === load && settled.revision === revision ? settled.state : { status: 'loading' };
}

function ProcedureFields({ value, locked, change, kit: { TextArea } }: {
  kit: MemoryAdminKit;
  value: Pick<MemoryProcedure, 'whenToUse' | 'steps' | 'watchFor'>;
  locked: boolean;
  change: (patch: Partial<Pick<MemoryProcedure, 'whenToUse' | 'steps' | 'watchFor'>>) => void;
}) {
  return <>
    <TextArea label="When to use" rows={3} required value={value.whenToUse} disabled={locked}
      onValueChange={({ value }) => change({ whenToUse: value })}/>
    <TextArea label="Steps" rows={8} required value={value.steps} disabled={locked}
      onValueChange={({ value }) => change({ steps: value })}/>
    <TextArea label="What to watch for" rows={4} value={value.watchFor} disabled={locked}
      onValueChange={({ value }) => change({ watchFor: value })}/>
  </>;
}

function EditFields({ draft, setDraft, tagText, setTagText, locked, kit }: {
  kit: MemoryAdminKit;
  draft: MemoryRecord; setDraft: (record: MemoryRecord) => void;
  tagText: string; setTagText: (value: string) => void; locked: boolean;
}) {
  const { TextField, Select, TextArea } = kit;
  return <>
    <TextField label="Title" required value={draft.title} disabled={locked}
      onValueChange={({ value }) => setDraft({ ...draft, title: value })}/>
    {draft.type === 'procedure'
      ? <ProcedureFields kit={kit} value={draft} locked={locked} change={patch => setDraft({ ...draft, ...patch })}/>
      : <>
        <Select label="Kind" options={KIND_OPTIONS} value={draft.kind} disabled={locked}
          onValueChange={({ value }) => {
            const kind = NOTE_KINDS.find(item => item === value);
            if (kind) setDraft({ ...draft, kind });
          }}/>
        <TextArea label="Body" rows={8} value={draft.body} disabled={locked}
          onValueChange={({ value }) => setDraft({ ...draft, body: value })}/>
      </>}
    <TextArea label="Tags (one per line)" rows={3} value={tagText} disabled={locked}
      onValueChange={({ value }) => setTagText(value)}/>
    <TextField label="App scope (blank for general)" value={draft.appId ?? ''} disabled={locked}
      onValueChange={({ value }) => setDraft({ ...draft, appId: value })}/>
  </>;
}

function toSave(draft: MemoryRecord, tagText: string, fields: readonly MemoryField[]): SaveMemory {
  const { id, title, appId } = draft;
  const common = { id, title, fields, appId: appId?.trim() || null, tags: tagText.split('\n').map(tag => tag.trim()).filter(Boolean) };
  return draft.type === 'note'
    ? { ...common, type: 'note', kind: draft.kind, body: draft.body }
    : { ...common, type: 'procedure', whenToUse: draft.whenToUse, steps: draft.steps, watchFor: draft.watchFor };
}

function Editor({ record, api, onChange, kit }: {
  record: MemoryRecord; api: MemoryAdminApi; onChange: () => void; kit: MemoryAdminKit;
}) {
  const { Button, Notice } = kit;
  const [draft, setDraft] = useState(record);
  const [customFields, setCustomFields] = useState(() => fieldDrafts(record.fields));
  const [tagText, setTagText] = useState(record.tags.join('\n'));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const deleted = record.deletedAt !== null;
  const ref = { type: record.type, id: record.id };

  async function run(action: () => Result<unknown>) {
    setPending(true);
    setError(undefined);
    try {
      await action();
      onChange();
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setPending(false);
    }
  }

  return <form onSubmit={event => {
    event.preventDefault();
    if (!pending && !deleted) void run(() => api.save(toSave(draft, tagText, savedFields(customFields))));
  }}>
    <h2>{record.title}</h2>
    <EditFields kit={kit} draft={draft} setDraft={setDraft} tagText={tagText} setTagText={setTagText} locked={pending || deleted}/>
    <FieldsEditor fields={customFields} change={setCustomFields} kit={kit} locked={pending || deleted}/>
    {error && <Notice tone="danger">{error}</Notice>}
    {deleted
      ? <Button type="button" pending={pending} onPress={() => void run(() => api.restore(ref))}>Restore</Button>
      : <>
        <Button type="submit" variant="primary" disabled={pending}>Save</Button>
        <Button type="button" variant="danger" disabled={pending} onPress={() => void run(() => api.delete(ref))}>Move to trash</Button>
      </>}
  </form>;
}

function RecordDetail({ record, api, onChange, kit, trash }: {
  record: MemoryRef; trash: boolean; api: MemoryAdminApi; onChange: () => void; kit: MemoryAdminKit;
}) {
  const { Notice, Spinner } = kit;
  const load = useCallback(() => api.read(record, { includeDeleted: trash }), [api, record, trash]);
  const state = useLoad(load);
  if (state.status === 'loading') return <Spinner label="Loading record"/>;
  if (state.status === 'error') return <Notice tone="danger">{state.message}</Notice>;
  return <Editor kit={kit} record={state.data} api={api} onChange={onChange}/>;
}

function RecordList({ state, offset, setOffset, onSelect, kit: { Button, Notice, Spinner } }: {
  kit: MemoryAdminKit;
  state: LoadState<readonly MemorySummary[]>; offset: number;
  setOffset: (offset: number) => void; onSelect: (record: MemoryRef) => void;
}) {
  if (state.status === 'loading') return <Spinner label="Loading memory"/>;
  if (state.status === 'error') return <Notice tone="danger">{state.message}</Notice>;
  const records = state.data.slice(0, PAGE_SIZE);
  return <>
    {records.length === 0 && <Notice>No records here.</Notice>}
    <ul>{records.map(record => <li key={`${record.type}:${record.id}`}>
      <Button onPress={() => onSelect({ type: record.type, id: record.id })}>
        {record.title}
      </Button>
      <span>{record.type === 'note' ? 'Note' : 'Procedure'}</span>
    </li>)}</ul>
    <nav aria-label="Memory pages">
      <Button disabled={offset === 0} onPress={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>Previous</Button>
      <Button disabled={state.data.length <= PAGE_SIZE} onPress={() => setOffset(offset + PAGE_SIZE)}>Next</Button>
    </nav>
  </>;
}

/** Mount inside the host's admin layout with its kit and a scoped memory API. */
export function MemoryRecordsPage({ api, kit }: { api: MemoryAdminApi; kit: MemoryAdminKit }) {
  const { Select } = kit;
  const [view, setView] = useState('active');
  const [offset, setOffset] = useState(0);
  const [query, setQuery] = useState<BrowseMemory>({});
  const [selected, setSelected] = useState<MemoryRef>();
  const [revision, setRevision] = useState(0);
  const load = useCallback(() => api.list({ ...query, deleted: view === 'trash', limit: PAGE_SIZE + 1, offset }), [api, query, view, offset]);
  const records = useLoad(load, revision);
  const loadFields = useCallback(() => api.listFields?.() ?? [], [api]);
  const fieldDefs = useLoad(loadFields, revision);
  const loadReport = useCallback(() => api.lastTidyReport?.() ?? { removed: [], capped: [] }, [api]);
  const report = useLoad(loadReport, revision);
  useEffect(() => {
    if (offset > 0 && records.status === 'ready' && records.data.length === 0) {
      setOffset(Math.max(0, offset - PAGE_SIZE));
      setSelected(undefined);
    }
  }, [offset, records]);

  function showPage(next: number) {
    setOffset(next);
    setSelected(undefined);
  }

  return <section className="page">
    <h1>Memory</h1>
    <Select label="View" value={view} options={[{ value: 'active', label: 'Active' }, { value: 'trash', label: 'Trash' }]}
      onValueChange={({ value }) => { setView(value); showPage(0); }}/>
    <MemoryQueryControls kit={kit} definitions={fieldDefs.status === 'ready' ? fieldDefs.data : []}
      apply={next => { setQuery(next); showPage(0); }}/>
    <TidyReport state={report}/>
    <RecordList kit={kit} state={records} offset={offset} setOffset={showPage} onSelect={next => setSelected(current => sameRecord(current, next) ? current : next)}/>
    {selected && <RecordDetail trash={view === 'trash'} kit={kit} key={`${selected.type}:${selected.id}`} record={selected} api={api}
      onChange={() => {
        setSelected(current => current === selected ? undefined : current);
        setRevision(value => value + 1);
      }}/>}
  </section>;
}

function sameRecord(first: MemoryRef | undefined, next: MemoryRef): boolean {
  return first?.id === next.id && first.type === next.type;
}

function TidyReport({ state }: { state: LoadState<MemoryTidyReport> }) {
  if (state.status !== 'ready' || (!state.data.removed.length && !state.data.capped.length)) return null;
  return <details>
    <summary>Latest memory cleanup</summary>
    <ul>{state.data.removed.map((record, index) => <li key={index}>{record.title} · {record.reason}</li>)}</ul>
    {state.data.capped.length > 0 && <p>Protected content keeps {state.data.capped.length} tables above their limits.</p>}
  </details>;
}
