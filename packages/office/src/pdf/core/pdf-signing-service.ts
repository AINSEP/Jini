import { CommandRefusal } from '../command-errors.js';
import type { PdfInspection, PdfPageLayout, PdfSigningSuggestion, PdfSigningFieldInput, PdfSigningField } from '../index.js';
import type { PdfSigningBridge, PdfSigningDraft, PdfSigningFillValue, PdfSigningTarget } from '../workspace.js';

export type SigningBatch = { values?: PdfSigningFillValue[] | undefined; placements?: (PdfSigningFieldInput & { initialValue?: string | boolean | undefined })[] | undefined; marks?: { fieldId?: string | undefined }; dateFieldId?: string | undefined; finish?: boolean };
export type SigningBatchTarget = PdfSigningTarget & { batch: SigningBatch; expectedAppearance?: string | undefined } & Pick<Parameters<PdfSigningBridge['finish']>[0], 'values' | 'includeCertificate'> & { chatId?: string | undefined };

export type SigningFieldUpdates = Map<string, { before: PdfSigningField; after: PdfSigningField }>;
export type SigningBatchPlan = { draft: PdfSigningDraft; updates: SigningFieldUpdates; created: Map<string, PdfSigningField> };

export type PdfSigningService = Pick<PdfSigningBridge, 'update'> & {
  state(input: { id: string }): Awaited<ReturnType<PdfSigningBridge['state']>>;
  adopt(input: Parameters<PdfSigningBridge['adopt']>[0]): void;
  inspect(id: string): Promise<PdfInspection>;
  pageCount(id: string): Promise<number | null>;
  summary(input: { id: string }): { fields: number; pending: number; signedCopyId?: string };
  detect(input: { id: string }): Promise<PdfSigningSuggestion[]>;
  layout(input: { id: string; pages?: number[] | undefined; includeRules?: boolean | undefined; lineOffset?: number | undefined }): Promise<PdfPageLayout[]>;
  finish(input: Parameters<PdfSigningBridge['finish']>[0] & { chatId?: string | undefined }, actor: 'user' | 'agent', signal?: AbortSignal): Promise<PdfSigningDraft>;
  newDraft(input: PdfSigningTarget): { draft: PdfSigningDraft; undo: () => void };
  blank(id: string, blankId: string): { position: Pick<PdfSigningFieldInput, 'page' | 'x' | 'y' | 'width' | 'height' | 'blank'>; page: PdfPageLayout; checkbox: boolean; caption?: string | undefined } | undefined;
  placeFields(id: string, fields: PdfSigningFieldInput[]): Promise<PdfSigningFieldInput[]>;
  restoreField(input: { id: string; fieldId: string }): PdfSigningDraft;
  removeField(input: PdfSigningTarget & { fieldId: string }): { draft: PdfSigningDraft; undo: () => void };
  planBatch(input: SigningBatchTarget): SigningBatchPlan;
  applyBatch(input: SigningBatchTarget): { draft: PdfSigningDraft; undo: () => void };
  finishBatch(input: SigningBatchTarget, actor: 'user' | 'agent', authorize: () => void, signal?: AbortSignal): Promise<PdfSigningDraft>;
};

type Undoable = Promise<{ draft: PdfSigningDraft; undo: () => Promise<void> }>;

/** `PdfSigningService` for a host with an asynchronous store: the same members, awaited. */
export type AsyncPdfSigningService = Pick<PdfSigningService, 'update' | 'inspect' | 'pageCount' | 'detect' | 'layout' | 'finish' | 'blank' | 'placeFields'> & {
  state(input: { id: string }): ReturnType<PdfSigningBridge['state']>;
  adopt(input: Parameters<PdfSigningBridge['adopt']>[0]): Promise<void>;
  summary(input: { id: string }): Promise<ReturnType<PdfSigningService['summary']>>;
  newDraft(input: PdfSigningTarget): Undoable;
  restoreField(input: { id: string; fieldId: string }): Promise<PdfSigningDraft>;
  removeField(input: PdfSigningTarget & { fieldId: string }): Undoable;
  planBatch(input: SigningBatchTarget): Promise<SigningBatchPlan>;
  applyBatch(input: SigningBatchTarget): Undoable;
  finishBatch(input: SigningBatchTarget, actor: 'user' | 'agent', authorize: () => void | Promise<void>, signal?: AbortSignal): Promise<PdfSigningDraft>;
};

export function signingFinishBlocker(draft: PdfSigningDraft) {
  if (draft.fields.some(({ required, value }) => required && !value)) return 'Complete the required fields before finishing.';
  if (!draft.fields.some(({ value }) => value?.kind === 'mark')) return 'Apply a signature or initials before finishing.';
}

export function requireReadyToFinish(draft: PdfSigningDraft, actor: 'user' | 'agent') {
  // Missing signer action is not editable input. Report it before ordinary field validation.
  if (actor === 'agent' && (
    !draft.fields.some(({ value }) => value?.kind === 'mark') ||
    draft.fields.some(({ required, value, kind }) => required && !value && (kind === 'signature' || kind === 'initials'))
  )) throw new CommandRefusal('HUMAN_REQUIRED');
  const blocker = signingFinishBlocker(draft);
  if (blocker) throw new CommandRefusal('INPUT', blocker);
}
