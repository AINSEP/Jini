import type { DocumentsUi } from '../ports.js';
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type RefObject } from 'react';
import { pdfSigningLabels, type PdfSignatureAppearance, type PdfSigningField, type PdfSigningKind, type PdfSigningRect, type PdfSigningSuggestion } from '@jini-ai/office/pdf';
import { pdfSigningKinds } from '@jini-ai/office/pdf';
import { clamp, fieldGeometry, geometryChanged, pdfPoint, type FieldGesture } from './field-geometry.js';
import { SignaturePreview } from './SignatureDialog.js';

export const signingDragType = 'application/x-jini-office-signing-field';

const sizes: Record<PdfSigningKind, [number, number]> = {
  signature: [0.24, 0.057], initials: [0.12, 0.048], date: [0.18, 0.042],
  name: [0.22, 0.042], text: [0.23, 0.042], checkbox: [0.085, 0.038], email: [0.30, 0.042],
};

export function boundsFor(kind: PdfSigningKind, x: number, y: number) {
  const [width, height] = sizes[kind];
  return { x: clamp(x, 0, 1 - width), y: clamp(y, 0, 1 - height), width, height };
}

function position({ x, y, width, height }: PdfSigningRect): CSSProperties {
  return { left: x * 100 + '%', top: y * 100 + '%', width: width * 100 + '%', height: height * 100 + '%' };
}

type UpdateGeometry = (rect: PdfSigningRect, revision: number) => Promise<unknown>;
type Gesture = { mode: FieldGesture; pointer: number; x: number; y: number; revision: number; field: PdfSigningRect };

function keyboardBounds(event: React.KeyboardEvent<HTMLButtonElement>, field: PdfSigningField, mode: FieldGesture) {
  const offsets = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as const;
  const offset = offsets[event.key as keyof typeof offsets];
  if (!offset) return;
  event.preventDefault();
  const step = event.shiftKey ? 0.05 : 0.01;
  return fieldGeometry(field, mode, offset[0] * step, offset[1] * step);
}

function useSaveFieldGeometry(update: UpdateGeometry, setPreview: (rect?: PdfSigningRect) => void) {
  const saving = useRef(false);
  const save = async (before: PdfSigningRect, rect: PdfSigningRect, revision: number) => {
    if (!geometryChanged(before, rect)) { setPreview(undefined); return; }
    saving.current = true;
    setPreview(rect);
    try { await update(rect, revision); }
    finally {
      saving.current = false;
      setPreview(undefined);
    }
  };
  return { save, saving };
}

function useFieldGesture({ layer, field, update, revision }: {
  layer: RefObject<HTMLDivElement | null>; field: PdfSigningField; update: UpdateGeometry; revision: number;
}) {
  const gesture = useRef<Gesture | null>(null);
  const [preview, setPreview] = useState<PdfSigningRect>();
  const { save, saving } = useSaveFieldGeometry(update, setPreview);
  const point = (event: PointerEvent) => layer.current && pdfPoint(layer.current.getBoundingClientRect(), event.clientX, event.clientY);
  const cancel = (event: PointerEvent<HTMLButtonElement>) => {
    if (gesture.current?.pointer !== event.pointerId) return;
    gesture.current = null;
    setPreview(undefined);
  };
  return {
    preview,
    handle: (mode: FieldGesture) => ({
      onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => {
        if (saving.current || gesture.current) return;
        const rect = keyboardBounds(event, field, mode);
        if (rect) void save(field, rect, revision);
      },
      onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
        if (event.button !== 0 || saving.current || gesture.current) return;
        const origin = point(event);
        if (!origin) return;
        gesture.current = { mode, pointer: event.pointerId, ...origin, revision, field };
        event.currentTarget.setPointerCapture(event.pointerId);
      },
      onPointerMove: (event: PointerEvent<HTMLButtonElement>) => {
        const drag = gesture.current;
        const next = point(event);
        if (drag?.pointer === event.pointerId && next) setPreview(fieldGeometry(drag.field, drag.mode, next.x - drag.x, next.y - drag.y));
      },
      onPointerUp: (event: PointerEvent<HTMLButtonElement>) => {
        const drag = gesture.current;
        if (drag?.pointer !== event.pointerId) return;
        const next = point(event);
        gesture.current = null;
        if (next) void save(drag.field, fieldGeometry(drag.field, drag.mode, next.x - drag.x, next.y - drag.y), drag.revision);
        else setPreview(undefined);
      },
      onPointerCancel: cancel,
      onLostPointerCapture: cancel,
    }),
  };
}

function AppliedValue({ ui, field, appearance }: { field: PdfSigningField; appearance?: PdfSignatureAppearance | undefined } & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  const { value, kind } = field;
  if (value?.kind === 'mark') return appearance ? <SignaturePreview ui={ui} appearance={appearance} initials={kind === 'initials'} /> : t('Applied');
  if (value?.kind === 'text') return value.text;
  if (value?.kind === 'checkbox') return value.checked ? '✓' : '☐';
  return t(pdfSigningLabels[kind]);
}

type FieldTabProps = {
  target: { id: string; revision: number }; field: PdfSigningField; appearance?: PdfSignatureAppearance | undefined; active: boolean; selected: boolean; busy: boolean;
  layer: RefObject<HTMLDivElement | null>; open: () => void; edit: () => void; remove?: (() => void) | undefined; update: UpdateGeometry;
};

function FieldTab({ ui, useFieldGestureHook = useFieldGesture, target, field, appearance, active, selected, busy, layer, open, edit, remove, update }: FieldTabProps & { ui: DocumentsUi; useFieldGestureHook?: typeof useFieldGesture | undefined }) {
  const { useT, pageEntity } = ui;
  const t = useT();
  const button = useRef<HTMLButtonElement>(null);
  const { preview, handle } = useFieldGestureHook({ layer, field, update, revision: target.revision });
  useEffect(() => {
    if (!active || !button.current) return;
    // Opening a field's settings also makes it active. The panel keeps the focus, so Escape closes it.
    if (button.current.ownerDocument.activeElement?.closest('.jini-office-sign-settings')) return;
    button.current.focus({ preventScroll: true });
  }, [active]);
  const label = t(pdfSigningLabels[field.kind]);
  const editing = !field.value;
  const signer = field.signer || t('You');
  return <div className="jini-office-sign-tab" {...pageEntity({ kind: 'pdf-field', id: field.id, parentId: target.id,
    page: field.page, revision: target.revision }, selected)} data-active={active} data-completed={Boolean(field.value)} style={position(preview ?? field)}
    onKeyDown={(event) => {
      if (busy || !remove || (event.key !== 'Delete' && event.key !== 'Backspace')) return;
      event.preventDefault();
      event.stopPropagation();
      remove();
    }}>
    <button type="button" ref={button} className="jini-office-sign-tab-value" disabled={busy}
      aria-label={t('{label} for {signer}, {value3}{value4}', { label, signer, value3: t(field.required ? 'required' : 'optional'), value4: field.value ? t(', completed') : '' })}
      title={label + ' · ' + signer} onClick={open}><AppliedValue ui={ui} field={field} appearance={appearance} /></button>
    {remove && <ui.IconButton className="jini-office-sign-delete" icon="close-line" label={t('Remove field')} aria-keyshortcuts="Delete Backspace"
      disabled={busy} onClick={remove} />}
    {editing && <>
      <button type="button" title={t('Drag to move')} aria-label={t('Move {label}', { label })} disabled={busy}
        className="jini-office-sign-move" onClick={(event) => { if (event.detail === 0) edit(); }} {...handle('move')}>⠿</button>
      <button type="button" title={t('Drag to resize')} aria-label={t('Resize {label}', { label })} disabled={busy}
        className="jini-office-sign-resize" onClick={(event) => { if (event.detail === 0) edit(); }} {...handle('resize')} />
    </>}
  </div>;
}

type PageProps = {
  page: number; target: FieldTabProps['target']; fields: PdfSigningField[]; appearances: Record<string, PdfSignatureAppearance>; suggestions: PdfSigningSuggestion[];
  placement?: PdfSigningKind | undefined; active?: string | undefined; selected?: string | undefined; busy: boolean; canPlace: boolean; dragging: boolean; signer: string;
  add: (kind: PdfSigningKind, rect: PdfSigningRect) => void; open: (field: PdfSigningField) => void; edit: (field: PdfSigningField) => void;
  remove?: ((field: PdfSigningField) => void) | undefined;
  update: (field: PdfSigningField, rect: PdfSigningRect, revision: number) => Promise<unknown>;
};

/** Centers the new field on the pointer, so a click or drop lands where the user aimed. */
function placementAt(element: HTMLDivElement, clientX: number, clientY: number, kind: PdfSigningKind) {
  const { left, top, width, height } = element.getBoundingClientRect();
  const [fieldWidth, fieldHeight] = sizes[kind];
  return boundsFor(kind, (clientX - left) / width - fieldWidth / 2, (clientY - top) / height - fieldHeight / 2);
}

export function PdfSigningPage({ ui, page, target, fields, appearances, suggestions, placement, active, selected, busy, canPlace, dragging, signer, add, open, edit, remove, update }: PageProps & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  const layer = useRef<HTMLDivElement>(null);
  const placing = canPlace && placement;
  return <div ref={layer} className="jini-office-sign-layer" role="group" data-placement={Boolean(placement)} data-drop={canPlace && dragging}
    aria-label={t('Signing fields on page {page}', { page })}
    onDragOver={(event) => {
      if (!canPlace || !event.dataTransfer.types.includes(signingDragType)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    }}
    onDrop={(event) => {
      if (!canPlace) return;
      const kind = pdfSigningKinds.find((value) => value === event.dataTransfer.getData(signingDragType));
      if (!kind || (!signer && kind !== 'signature' && kind !== 'initials')) return;
      event.preventDefault();
      add(kind, placementAt(event.currentTarget, event.clientX, event.clientY, kind));
    }}
  >
    {placing && <button className="jini-office-sign-placement" type="button" aria-label={t('Place on this page')}
      onClick={(event) => {
        if (!layer.current) return;
        const rect = event.detail === 0 ? boundsFor(placing, 0.38, 0.46)
          : placementAt(layer.current, event.clientX, event.clientY, placing);
        add(placing, rect);
      }} />}
    {suggestions.map((suggestion, i) => <span key={i} className="jini-office-sign-suggestion" style={position(suggestion)} aria-hidden="true" />)}
    {fields.map((field) => <FieldTab ui={ui} key={field.id} target={target} layer={layer} field={field} active={active === field.id} selected={selected === field.id}
      appearance={field.value?.kind === 'mark' ? appearances[field.value.appearanceId] : undefined}
      busy={busy} remove={remove && (() => remove(field))} open={() => open(field)} edit={() => edit(field)} update={(rect, revision) => update(field, rect, revision)} />)}
  </div>;
}
