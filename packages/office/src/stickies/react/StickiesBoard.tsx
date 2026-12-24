import { stickyColor, type StickyNote } from '../wire.js';
import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { rectSortingStrategy, SortableContext, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useCallback, useState } from 'react';
import type { StickiesPage } from '../wire.js';
import type { StickyBoardUi } from './ports.js';
import { StickyEditor } from './StickyEditor.js';

const colors = { yellow: 'Yellow', green: 'Green', blue: 'Blue', pink: 'Pink', gray: 'Gray' } as const;
const withHostClass = (base: string, host?: string) => host ? `${base} ${host}` : base;

function StickyActions({ note, native, busy, run, remove, ui }: {
  ui: StickyBoardUi;
  note: StickyNote; native: boolean; busy: boolean;
  run: ReturnType<StickyBoardUi['useTaskAction']>['run']; remove: () => void;
}) {
  const t = ui.useT();
  const { IconButton, invoke } = ui;
  const toggle = note.pinned ? 'stickies.unpin' : 'stickies.pin';
  return <div className="jini-office-sticky-controls">
    <label className="jini-office-sticky-choice">
      <select aria-label={t('Sticky color')} title={t('Sticky color')} value={note.color} disabled={busy}
        onChange={(event) => {
          const color = stickyColor.parse(event.target.value);
          run({ work: async () => { await invoke('stickies.update', { id: note.id, color }); } });
        }}>
        {stickyColor.options.map((color) => <option key={color} value={color}>{t(colors[color])}</option>)}
      </select>
    </label>
    {(native || note.pinned) && <IconButton icon={note.pinned ? 'pushpin-fill' : 'pushpin-line'} aria-pressed={note.pinned}
      label={t(note.pinned ? 'Unpin sticky' : 'Pin sticky to desktop')} disabled={busy}
      onClick={() => run({ work: async () => { await invoke(toggle, { id: note.id }); } })} />}
    <IconButton icon="delete-bin-line" label={t('Move sticky to Trash')} disabled={busy} onClick={remove} />
  </div>;
}

function StickyCard({ note, native, busy, focus, remove, ui, useSortableHook = useSortable }: {
  useSortableHook?: typeof useSortable;
  ui: StickyBoardUi;
  note: StickyNote; native: boolean; busy: boolean; focus: boolean; remove: () => void;
}) {
  const t = ui.useT();
  const { IconButton, invoke, useTaskAction } = ui;
  const action = useTaskAction();
  const sort = useSortableHook({ id: note.id, disabled: busy });
  const bindCard = useCallback((node: HTMLLIElement | null) => {
    sort.setNodeRef(node);
    if (focus && node) {
      node.scrollIntoView({ block: 'nearest' });
      node.querySelector('textarea')?.focus({ preventScroll: true });
    }
  }, [focus, sort.setNodeRef]);

  return <li ref={bindCard}
    className="jini-office-card jini-office-sticky-card" data-color={note.color} data-dragging={sort.isDragging || undefined}
    style={{ transform: CSS.Transform.toString(sort.transform) }}>
    <header className="jini-office-sticky-card-header">
      <IconButton icon="draggable" label={t('Reorder sticky')}
        className={withHostClass('jini-office-icon-button jini-office-sticky-handle', ui.buttonClassNames?.handle)}
        ref={sort.setActivatorNodeRef} {...sort.attributes} {...sort.listeners} aria-roledescription={t('Sortable sticky')} disabled={busy} />
      <StickyActions ui={ui} note={note} native={native} busy={action.busy} run={action.run} remove={remove} />
    </header>
    <StickyEditor ui={ui} note={note} save={(input) => invoke('stickies.update', { id: note.id, ...input })}
      draftControls
      convert={ui.tasksAvailable === false ? undefined : async () => {
        const { id } = await invoke('stickies.to_todo', { id: note.id });
        ui.navigate((await invoke('task.open', { id })).href);
      }} />
    {action.error && <p role="alert">{t(action.error)}</p>}
  </li>;
}

function StickyGrid({ data, focusId, move, busy, remove, ui, useSensorHook = useSensor, useSensorsHook = useSensors }: {
  useSensorHook?: typeof useSensor; useSensorsHook?: typeof useSensors;
  ui: StickyBoardUi;
  data: StickiesPage; focusId?: string | undefined; move: (id: string, position: number) => void;
  busy: boolean; remove: (note: StickyNote) => void;
}) {
  const t = ui.useT();
  const sensors = useSensorsHook(useSensorHook(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensorHook(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const ids = data.items.map(({ id }) => id);
  const dropped = ({ active, over }: DragEndEvent) => {
    if (over && active.id !== over.id) {
      const position = ids.indexOf(String(over.id)) + 1;
      if (position) move(String(active.id), position);
    }
  };
  return <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={dropped} accessibility={{
    screenReaderInstructions: { draggable: t('Press Space to pick up a sticky, arrow keys to move it, Space to drop it, or Escape to cancel.') },
    announcements: {
      onDragStart: () => t('Sticky picked up.'),
      onDragOver: ({ over }) => over ? t('Position {position}', { position: ids.indexOf(String(over.id)) + 1 }) : undefined,
      onDragEnd: ({ over }) => over ? t('Sticky dropped.') : t('Reorder canceled.'),
      onDragCancel: () => t('Reorder canceled.'),
    },
  }}>
    <SortableContext items={ids} strategy={rectSortingStrategy}>
      <ul className="jini-office-sticky-grid" aria-label={t('Stickies')}>
        {data.items.map((note) => <StickyCard ui={ui} key={note.id} note={note} native={data.desktopAvailable} busy={busy}
          focus={focusId === note.id} remove={() => remove(note)} />)}
      </ul>
    </SortableContext>
  </DndContext>;
}

function BoardStatus({ error, loading, ui }: { error?: string | undefined; loading: boolean; ui: StickyBoardUi }) {
  const t = ui.useT();
  if (error) return <p role="alert">{t(error)}</p>;
  return loading ? <p role="status">{t('Loading stickies…')}</p> : null;
}

export function StickiesBoard({ focusId, ui }: { focusId?: string | undefined; ui: StickyBoardUi }) {
  const t = ui.useT();
  const { IconButton, EmptyState, WorkspaceConfirmation, invoke, useNotesRead, useTaskAction } = ui;
  const read = useCallback(() => invoke('stickies.list', {}), [invoke]);
  const result = useNotesRead({ bridge: ui.events, read });
  const action = useTaskAction();
  const [selected, setSelected] = useState<StickyNote>();
  const [created, setCreated] = useState<string>();
  return <section className="jini-office-stickies" aria-label={t('Stickies')}>
    <div className="jini-office-page-actions">
      <IconButton className={withHostClass('jini-office-button is-primary', ui.buttonClassNames?.create)} icon="add-line" label={t('New sticky')} disabled={action.busy}
        onClick={() => action.run({ work: async () => { setCreated((await invoke('stickies.create', {})).id); } })} />
    </div>
    {action.error && <p role="alert">{t(action.error)}</p>}
    <BoardStatus ui={ui} error={result?.error} loading={!result} />
    {result?.value && (result.value.items.length ?
      <StickyGrid ui={ui} data={result.value} focusId={created ?? focusId} busy={action.busy} remove={setSelected}
        move={(id, position) => action.run({ work: async () => { await invoke('stickies.move', { id, position }); } })} />
      : <EmptyState title={t('No stickies yet')} hint={t('Add a sticky for something you want to remember.')} />)}
    {selected && <WorkspaceConfirmation title={t('Move sticky to Trash?')} body={<p>{t('You can restore it from Trash.')}</p>}
      confirmLabel={t('Move to Trash')} onCancel={() => setSelected(undefined)} onConfirm={async () => {
        await invoke('stickies.delete', { id: selected.id });
        setSelected(undefined);
      }} />}
  </section>;
}
