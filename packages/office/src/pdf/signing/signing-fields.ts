import { CommandRefusal } from '../command-errors.js';
import { createHash, randomUUID } from 'node:crypto';
import type { PdfSignatureAppearance, PdfSigningField, PdfSigningFieldInput, PdfSigningValue } from '../index.js';
import { formatPdfSigningDate, InvalidPdfSigningDate, pdfSigningLabels } from '../index.js';
import { type PdfSigningChange, type PdfSigningDraft, type PdfSigningImageLimits, maxSigningFields } from '../workspace.js';
import { z } from 'zod';
import type { SigningBatch, SigningBatchPlan, SigningFieldUpdates } from '../core/pdf-signing-service.js';

type Fill = Extract<PdfSigningChange, { action: 'apply' }>;
const emailAddress = z.email();

export function isMark(kind: PdfSigningField['kind']) {
  return kind === 'signature' || kind === 'initials';
}

export function sameSigner(first: string, second: string) {
  return first.normalize('NFC').trim() === second.normalize('NFC').trim();
}

export function appearanceKey(appearance: PdfSignatureAppearance | null) {
  return createHash('sha256').update(JSON.stringify(appearance)).digest('hex');
}

const imageDimension = z.number().int().min(1).max(4096).default(4096);
const signingImageLimits = z.strictObject({ width: imageDimension, height: imageDimension, bytes: z.number().int().positive().optional() });
const fieldLimit = z.number().int().positive();

/** A host can lower the number of fields one document holds, never raise it past the built-in maximum. */
function checkFieldCapacity(current: PdfSigningDraft, added: number, maxFields?: number) {
  const limit = Math.min(maxSigningFields, maxFields === undefined ? maxSigningFields : fieldLimit.parse(maxFields));
  if (added > 0 && current.fields.length + added > limit) {
    throw new CommandRefusal('INPUT', `A signing draft can contain up to ${limit} fields. This one has ${current.fields.length}; remove some or add fewer.`);
  }
}

function checkImageBytes(size: number, limit?: number) {
  if (limit !== undefined && size > limit) {
    throw new CommandRefusal('INPUT', `The signing image is ${size} bytes. Use one no larger than ${limit} bytes.`);
  }
}

function checkPng(png: string, limits: z.output<typeof signingImageLimits>) {
  const bytes = Buffer.from(png, 'base64');
  if (bytes.length < 33 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
    || bytes.subarray(12, 16).toString('ascii') !== 'IHDR') throw new CommandRefusal('INPUT', 'Use a valid PNG signing image.');
  checkImageBytes(bytes.length, limits.bytes);
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (!width || !height) throw new CommandRefusal('INPUT', 'The signing image has invalid dimensions.');
  if (width > limits.width || height > limits.height) {
    const limit = limits.width === limits.height ? `${limits.width} pixels on each side` : `${limits.width} by ${limits.height} pixels`;
    throw new CommandRefusal('INPUT', `The signing image is ${width} by ${height} pixels. Use one no larger than ${limit}.`);
  }
}

export function checkAppearance(appearance: PdfSignatureAppearance | null, limits: PdfSigningImageLimits = {}) {
  if (!appearance || appearance.kind === 'type') return;
  const validated = signingImageLimits.parse(limits);
  checkPng(appearance.signature.png, validated);
  checkPng(appearance.initials.png, validated);
}

/** The signer's calendar date on this computer; the stored `at` stays a UTC timestamp for the certificate. */
export function localSigningDate(at: string) {
  const date = new Date(at);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function canUseAppearance(signer: string, appearance?: PdfSignatureAppearance | null): appearance is PdfSignatureAppearance {
  return Boolean(appearance && (!signer || sameSigner(signer, appearance.name)));
}

function markValue(signer: string, at: string, appearance?: PdfSignatureAppearance): PdfSigningValue {
  if (!canUseAppearance(signer, appearance)) throw new CommandRefusal('INPUT', 'Adopt a signature for the assigned signer first.');
  return { kind: 'mark', appearanceId: appearanceKey(appearance), at };
}

function checkboxValue(required: boolean, checked: boolean | undefined, at: string): Extract<PdfSigningValue, { kind: 'checkbox' }> {
  if (required && !checked) throw new CommandRefusal('INPUT', 'Select the required checkbox to continue.');
  return { kind: 'checkbox', checked: Boolean(checked), at };
}

function dateValue(field: PdfSigningField, input: string, locale?: string) {
  try { return formatPdfSigningDate(input, field.dateFormat, locale); }
  catch (error) {
    if (error instanceof InvalidPdfSigningDate) throw new CommandRefusal('INPUT', (field.label ?? 'Date field') + '. ' + error.message);
    throw error;
  }
}

function fieldValue(field: PdfSigningField, value: string | boolean | undefined, at: string, locale?: string): Exclude<PdfSigningValue, { kind: 'mark' }> {
  if (field.kind === 'checkbox') {
    if (typeof value !== 'boolean') throw new CommandRefusal('INPUT', 'Give a true or false value for the checkbox.');
    return checkboxValue(field.required, value, at);
  }
  if (typeof value !== 'string' || !value.trim()) throw new CommandRefusal('INPUT', 'Enter text for this field.');
  const text = field.kind === 'date' ? dateValue(field, value, locale) : value;
  if (field.kind === 'email' && !emailAddress.safeParse(text).success) throw new CommandRefusal('INPUT', 'Enter a valid email address.');
  return { kind: 'text', text, at };
}

function filledValue({ field, input, appearance, at, locale }: {
  field: PdfSigningField; input: Fill; appearance?: PdfSignatureAppearance | undefined; at: string; locale?: string | undefined;
}): PdfSigningValue {
  if (isMark(field.kind)) return markValue(field.signer, at, appearance);
  const value = field.kind === 'checkbox' ? Boolean(input.checked) : field.kind === 'date' ? input.text ?? localSigningDate(at)
    : field.kind === 'name' ? field.signer : input.text;
  return fieldValue(field, value, at, locale);
}

function replaceField(draft: PdfSigningDraft, field: PdfSigningField) {
  draft.fields = draft.fields.map((existing) => existing.id === field.id ? field : existing);
}

function applyValue(draft: PdfSigningDraft, field: PdfSigningField, change: Fill, saved: PdfSignatureAppearance | null, locale?: string, imageLimits?: PdfSigningImageLimits) {
  const appearance = isMark(field.kind) ? change.appearance ?? saved ?? undefined : undefined;
  checkAppearance(appearance ?? null, imageLimits);
  const value = filledValue({ field, input: change, appearance, locale, at: new Date().toISOString() });
  if (value.kind === 'mark' && appearance) draft.appearances[value.appearanceId] = appearance;
  replaceField(draft, { ...field, signer: field.signer || appearance?.name || '', value });
}

function changeField({ draft, change, saved, locale, imageLimits }: {
  draft: PdfSigningDraft; change: Exclude<PdfSigningChange, { action: 'add' | 'signer' }>; saved: PdfSignatureAppearance | null; locale?: string | undefined; imageLimits?: PdfSigningImageLimits | undefined;
}) {
  const field = draft.fields.find(({ id }) => id === change.fieldId);
  if (!field) throw new CommandRefusal('INPUT', 'The signing field was removed.');
  if (change.action === 'clear') return replaceField(draft, { ...field, value: undefined });
  if (field.value && change.action !== 'remove') throw new CommandRefusal('INPUT', 'Clear the applied value before editing this field.');
  switch (change.action) {
    case 'remove':
      draft.fields = draft.fields.filter(({ id }) => id !== field.id);
      break;
    case 'edit':
      // The printed words belong to the spot the field was placed on: an edit neither drops nor rewrites them.
      replaceField(draft, { ...change.field, id: field.id, caption: field.caption });
      break;
    case 'apply':
      applyValue(draft, field, change, saved, locale, imageLimits);
      break;
  }
}

export function updatedDraft({ current, change, saved, locale, imageLimits, maxFields }: { current: PdfSigningDraft; change: PdfSigningChange; saved: PdfSignatureAppearance | null; locale?: string | undefined; imageLimits?: PdfSigningImageLimits | undefined; maxFields?: number | undefined }) {
  if (current.signedCopy) throw new CommandRefusal('INPUT', 'This signing draft has been finished.');
  const draft = { ...current, revision: current.revision + 1, appearances: { ...current.appearances } };
  if (change.action === 'add') {
    checkFieldCapacity(current, change.fields.length, maxFields);
    draft.fields = [...current.fields, ...change.fields.map((field) => ({ ...field, id: randomUUID() }))];
  } else if (change.action === 'signer') draft.signer = change.signer;
  else changeField({ draft, change, saved, locale, imageLimits });
  return withUsedAppearances(draft);
}

function withUsedAppearances(draft: PdfSigningDraft) {
  const used = new Set(draft.fields.flatMap(({ value }) => value?.kind === 'mark' ? [value.appearanceId] : []));
  if (used.size > 8) throw new CommandRefusal('INPUT', 'A document can use up to eight signing appearances.');
  draft.appearances = Object.fromEntries(Object.entries(draft.appearances).filter(([id]) => used.has(id)));
  return draft;
}

function emptyTarget(fields: PdfSigningField[], id: string) {
  const field = fields.find((field) => field.id === id);
  if (!field) throw new CommandRefusal('INPUT', 'The signing field was removed.');
  if (field.value) throw new CommandRefusal('INPUT', 'The signing field is already completed.');
  return field;
}

/** Which fields belong to the owner of `saved`. Without a saved signature only a draft that names nobody has an owner. */
function ownerFields(fields: readonly PdfSigningField[], saved: PdfSignatureAppearance | null) {
  const isOwner = (signer: string) => Boolean(saved && sameSigner(signer, saved.name));
  // An empty assignment is not evidence of ownership on a draft with another named signer.
  const hasOtherSigner = fields.some(({ signer }) => signer && !isOwner(signer));
  return ({ signer }: Pick<PdfSigningField, 'signer'>) => signer ? isOwner(signer) : !hasOtherSigner;
}

/** Whose boxes finishing may date unasked. Without a saved signature, a draft that names one signer is that signer's. */
function finishingOwnerFields(fields: readonly PdfSigningField[], draftSigner: string | null | undefined, saved: PdfSignatureAppearance | null): Datable {
  const names = [draftSigner, ...fields.map(({ signer }) => signer)].filter((name): name is string => Boolean(name));
  const only = names[0];
  if (saved || !only || !names.every((name) => sameSigner(name, only))) return ownerFields(fields, saved);
  return ({ signer }) => !signer || sameSigner(signer, only);
}

function mentions(text: string, name: string) {
  const escaped = name.normalize('NFC').trim().replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu').test(text.normalize('NFC'));
}

/** Who may date a box by hand. Without a saved signature, a draft that names one signer is that signer's.
 * Every box is datable except one assigned or labelled to a different signer. The owner is the saved signature's name, else the draft's selected signer, else its only named signer. */
function handDatedFields(fields: readonly PdfSigningField[], draftSigner: string | null | undefined, saved: PdfSignatureAppearance | null): Datable {
  const names = [draftSigner, ...fields.map(({ signer }) => signer)].filter((name): name is string => Boolean(name));
  const lone = names.every((name) => sameSigner(name, names[0]!)) ? names[0] : undefined;
  const owner = saved?.name ?? (draftSigner || lone);
  const isOwner = (name: string) => Boolean(owner && sameSigner(name, owner));
  const others = names.filter((name) => !isOwner(name));
  return ({ signer, label, caption }) => signer ? isOwner(signer)
    : !others.some((name) => [label, caption].some((text) => text && mentions(text, name)));
}

export function eligibleSavedMarks(fields: PdfSigningField[], saved: PdfSignatureAppearance | null) {
  if (!saved) return [];
  const owned = ownerFields(fields, saved);
  return fields.filter((field) => !field.value && isMark(field.kind) && owned(field));
}

function reviewValue({ kind, signer, value }: PdfSigningField, appearances: PdfSigningDraft['appearances']) {
  if (!value) return;
  if (value.kind === 'text') return value.text;
  if (value.kind === 'checkbox') return value.checked ? 'Checked' : 'Unchecked';
  const mark = appearances[value.appearanceId];
  if (mark?.kind === 'type' && kind === 'initials') return `${mark.initials} (${mark.name})`;
  return `${mark?.name ?? signer} (${pdfSigningLabels[kind]})`;
}

export function signingReviewRows(draft: PdfSigningDraft, included?: ReadonlySet<string>, dateFieldId?: string) {
  return draft.fields.flatMap((field, index) => {
    const { id, kind, page, label } = field;
    if (included && !included.has(id)) return [];
    const value = reviewValue(field, draft.appearances);
    if (value === undefined) return [];
    // The approval must show which unassigned box the owner is explicitly claiming.
    const claim = id === dateFieldId ? ' · Your signing date' : '';
    return [{ label: `${label ?? pdfSigningLabels[kind]} · Page ${page} (${index + 1})${claim}`, value }];
  });
}

const notOwnersDate = 'Only the owner\'s own signing date can be filled here. Leave another signer\'s Date signed box for them.';
const dateSignedLabel = /^(?:date(?:\s+signed|\s+of\s+sign(?:ing|ature))?|signing\s+date|today['’]s\s+date)\s*:?\s*$/iu;

/** Wider than dateSignedLabel because it only refuses: any name for the box can mark it, and a box nothing names is one. */
function mayBeSigningDate(...names: (string | undefined)[]) {
  const named = names.filter((name): name is string => Boolean(name));
  return !named.length || named.some((name) => dateSignedLabel.test(name) || (/\bsign/iu.test(name) && /\bdated?\b/iu.test(name)));
}

type Datable = (field: PdfSigningField) => boolean;
type DateDraft = Pick<PdfSigningDraft, 'fields' | 'signer'>;

export function ownSigningDates({ fields, signer }: DateDraft, saved: PdfSignatureAppearance | null, finishing = true) {
  // Finishing can identify a lone signer from the draft even when no reusable mark is saved.
  const owned = finishing ? finishingOwnerFields(fields, signer, saved) : ownerFields(fields, saved);
  return (field: PdfSigningField) => field.kind === 'date' && !field.value
    && dateSignedLabel.test(field.label ?? field.caption ?? 'Date signed') && owned(field);
}

type Placement = NonNullable<SigningBatch['placements']>[number];
/** `automatic` decides what may be dated unasked; `explicit` what may take a given date. */
type Ownership = { automatic: ReturnType<typeof ownSigningDates>; explicit: Datable };

/** The value a newly placed field starts with. A batch never dates another signer's box for them:
 * any box that may be a signing date is left to its signer. */
function placedValue(field: PdfSigningField, initialValue: Placement['initialValue'], owned: Ownership, at: string) {
  const { caption } = field;
  if (field.kind !== 'date') return initialValue;
  if (initialValue === undefined) return owned.automatic(field) ? localSigningDate(at) : undefined;
  if (mayBeSigningDate(field.label, caption) && !owned.explicit(field)) throw new CommandRefusal('INPUT', notOwnersDate);
  return initialValue;
}

function placedFields({ current, batch, ownership, at, locale }: {
  current: PdfSigningDraft; batch: SigningBatch; ownership: (fields: PdfSigningField[]) => Ownership; at: string; locale?: string | undefined;
}): PdfSigningField[] {
  const existingBlanks = new Set(current.fields.flatMap(({ blank }) => blank ? [blank.id] : []));
  const placed = (batch.placements ?? []).map(({ initialValue, ...properties }) => {
    if (properties.blank && existingBlanks.has(properties.blank.id)) throw new CommandRefusal('INPUT', 'A field already uses that blank. Use its fieldId instead.');
    if (properties.blank) existingBlanks.add(properties.blank.id);
    return { field: { ...properties, id: randomUUID() }, initialValue };
  });
  const owned = ownership([...current.fields, ...placed.map(({ field }) => field)]);
  return placed.map(({ field, initialValue }) => {
    const value = placedValue(field, initialValue, owned, at);
    if (isMark(field.kind)) {
      if (!batch.marks || value !== undefined) throw new CommandRefusal('INPUT', 'Leave signature or initials blanks out of fill-only requests, and never supply a signature as text.');
      return field;
    }
    // A date box nobody may date here is placed empty.
    if (field.kind === 'date' && value === undefined) return field;
    return { ...field, value: fieldValue(field, value, at, locale) };
  });
}

function claimedSigningDate(fields: PdfSigningField[], { dateFieldId, finish, values }: SigningBatch) {
  if (!dateFieldId) return;
  const field = emptyTarget(fields, dateFieldId);
  // An explicit claim is only valid for one existing, unassigned date on the final approval card.
  if (!finish || field.signer || field.kind !== 'date' || !mayBeSigningDate(field.label, field.caption)) {
    throw new CommandRefusal('INPUT', 'Choose an unassigned signing date to claim on the final approval card.');
  }
  // A field ID alone must not infer consent to date the box or choose a date.
  if (!values?.some(({ fieldId }) => fieldId === dateFieldId)) {
    throw new CommandRefusal('INPUT', 'Supply a value for the claimed signing date.');
  }
  return field;
}

function planValues({ fields, values, owned, at, locale }: {
  fields: PdfSigningField[]; values: SigningBatch['values']; owned: Datable; at: string; locale?: string | undefined;
}): SigningFieldUpdates {
  const updates: SigningFieldUpdates = new Map();
  for (const { fieldId, value } of values ?? []) {
    if (updates.has(fieldId)) throw new CommandRefusal('INPUT', 'Give only one value per signing field.');
    const before = emptyTarget(fields, fieldId);
    if (isMark(before.kind)) throw new CommandRefusal('INPUT', 'Use a saved signature or initials for this field.');
    // A field saved without a caption is judged by its label alone: the page is not read again here.
    if (before.kind === 'date' && mayBeSigningDate(before.label, before.caption) && !owned(before)) throw new CommandRefusal('INPUT', notOwnersDate);
    updates.set(fieldId, { before, after: { ...before, value: fieldValue(before, value, at, locale) } });
  }
  return updates;
}

function planMarks({ draft, saved, marks, at, updates, imageLimits }: {
  draft: PdfSigningDraft; saved: PdfSignatureAppearance | null; marks: SigningBatch['marks']; at: string; updates: SigningFieldUpdates; imageLimits?: PdfSigningImageLimits | undefined;
}) {
  const fieldId = marks?.fieldId;
  if (fieldId && !saved) throw new CommandRefusal('INPUT', 'Save a signature before applying it to a field.');
  if (!marks || !saved) return;
  const markFields = fieldId ? [emptyTarget(draft.fields, fieldId)] : eligibleSavedMarks(draft.fields, saved);
  checkAppearance(saved, imageLimits);
  for (const before of markFields) {
    if (!isMark(before.kind)) throw new CommandRefusal('INPUT', 'Choose a signature or initials field.');
    const value = markValue(before.signer, at, saved);
    draft.appearances[appearanceKey(saved)] = saved;
    updates.set(before.id, { before, after: { ...before, signer: before.signer || saved.name, value } });
  }
}

/** Signing or finishing also dates the owner's empty "Date signed" boxes already on the page. */
function planSigningDates({ fields, owned, finishing, updates, at, locale }: {
  fields: PdfSigningField[]; owned: ReturnType<typeof ownSigningDates>; finishing: boolean | undefined; updates: SigningFieldUpdates; at: string; locale?: string | undefined;
}) {
  if (!finishing && ![...updates.values()].some(({ after }) => isMark(after.kind))) return;
  const pending = (field: PdfSigningField) => !updates.has(field.id) && owned(field);
  for (const before of fields.filter(pending)) {
    updates.set(before.id, { before, after: { ...before, value: fieldValue(before, localSigningDate(at), at, locale) } });
  }
}

/** Build a single draft revision, without persisting a partial batch if any field fails validation. */
export function planSigningBatch(current: PdfSigningDraft, saved: PdfSignatureAppearance | null, batch: SigningBatch, at: string, locale?: string, imageLimits?: PdfSigningImageLimits, maxFields?: number): SigningBatchPlan {
  if (current.signedCopy) throw new CommandRefusal('INPUT', 'This signing draft has been finished.');
  const draft = { ...current, revision: current.revision + 1, appearances: { ...current.appearances } };
  const ownership = (fields: PdfSigningField[]): Ownership =>
    ({ automatic: ownSigningDates({ fields, signer: current.signer ?? null }, saved, Boolean(batch.finish)),
      explicit: handDatedFields(fields, current.signer, saved) });
  checkFieldCapacity(current, batch.placements?.length ?? 0, maxFields);
  draft.fields = [...current.fields, ...placedFields({ current, batch, ownership, at, locale })];
  const owned = ownership(draft.fields);
  const claimed = claimedSigningDate(current.fields, batch);
  const updates = planValues({ fields: current.fields, values: batch.values, owned: (field) => field === claimed || owned.explicit(field), at, locale });
  planMarks({ draft, saved, marks: batch.marks, at, updates, imageLimits });
  // Only boxes that were already there: placedValue has decided about the ones this batch adds.
  planSigningDates({ fields: current.fields, owned: owned.automatic, finishing: batch.finish, updates, at, locale });
  draft.fields = draft.fields.map((field) => updates.get(field.id)?.after ?? field);
  return { draft: withUsedAppearances(draft), updates, created: new Map(draft.fields.slice(current.fields.length).map((field) => [field.id, field])) };
}

export function undoSigningBatch(current: PdfSigningDraft, updates: SigningFieldUpdates, created: SigningBatchPlan['created']) {
  if (current.signedCopy || [...[...updates.values()].map(({ after }) => after), ...created.values()].some((after) =>
    JSON.stringify(current.fields.find(({ id }) => id === after.id)) !== JSON.stringify(after))) return;
  const fields = current.fields.filter(({ id }) => !created.has(id)).map((field) => updates.get(field.id)?.before ?? field);
  return withUsedAppearances({ ...current, revision: current.revision + 1, fields });
}

export function validateNewPages(change: PdfSigningChange, pageCount: number) {
  const valid = (field: PdfSigningFieldInput) => field.page <= pageCount;
  if (change.action === 'add' && !change.fields.every(valid)) throw new CommandRefusal('INPUT', 'A signing field refers to an unavailable page.');
  if (change.action === 'edit' && !valid(change.field)) throw new CommandRefusal('INPUT', 'A signing field refers to an unavailable page.');
}
