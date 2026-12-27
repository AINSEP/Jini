import { revisionBinding, CommandRefusal, recordedInverse, withCommandUndo } from './command.js';
import type { PdfSigningDraft, PdfSigningTarget } from '../workspace.js';
import { appearanceKey, signingReviewRows } from '../signing/signing-fields.js';
import { signingFinishBlocker, type SigningBatch, type SigningBatchPlan, type SigningBatchTarget } from '../core/pdf-signing-service.js';
import { command, jsonOutput, type CommandCaller } from './command.js';
import type { PdfSigningCommands } from './command-ports.js';
import { formReviewRows } from './form-review.js';
import { requirePdfEntry } from '../core/pdf-library.js';
import { resolveBlank } from './signing-placements.js';
import { applySavedSignature, fillAndSign, fillSigningFields } from './signing-schemas.js';

export function publicDraft({ revision, signer, fields, signedCopy }: PdfSigningDraft) {
  return { revision, signer, signedCopy, fields: fields.map(({ value, ...field }) => ({ ...field, completed: Boolean(value) })) };
}

async function readBatchDraft({ signing, requireAccess }: Pick<PdfSigningCommands, 'signing' | 'requireAccess'>,
  target: PdfSigningTarget, caller: CommandCaller) {
  const { id, revision } = target;
  await requireAccess(id, caller);
  const { draft, saved } = await signing.state({ id });
  // Finishing advances the revision. Report the signed state even to callers holding the pre-sign revision.
  if (draft.signedCopy) throw new CommandRefusal('INPUT', 'This PDF is already signed. Open the signed copy, or start a new draft to sign again.');
  if (draft.revision !== revision) throw new CommandRefusal('INPUT', 'The signing draft changed. Reload it and try again.');
  return saved;
}

/** Date boxes this batch placed and left for someone to fill, so the caller does not assume they were dated. */
function emptyDates(fields: PdfSigningDraft['fields'], { placements = [] }: SigningBatch) {
  const placed = new Set(placements.map(({ blank }) => blank?.id));
  return fields.flatMap(({ id, kind, value, page, blank }) => kind === 'date' && !value && blank && placed.has(blank.id)
    ? [{ fieldId: id, blankId: blank.id, page }] : []);
}

function filledDraft(draft: PdfSigningDraft, batch: SigningBatch) {
  const emptyDateFields = emptyDates(draft.fields, batch);
  return { ...publicDraft(draft), ...(emptyDateFields.length && { emptyDateFields }) };
}

function assertBatchReady({ plan, batch, finish, saved }: { plan: SigningBatchPlan; batch: SigningBatch; finish: boolean; saved: boolean }) {
  if (!finish) {
    if (plan.updates.size || plan.created.size) return;
    throw new CommandRefusal('INPUT', 'No eligible fields were supplied. Read pdf.signing_state and choose pending fields.');
  }
  const blocker = signingFinishBlocker(plan.draft);
  if (!blocker) return;
  const pendingMarks = plan.draft.fields.some(({ kind, value, required }) => !value && required && (kind === 'signature' || kind === 'initials'));
  if (pendingMarks) throw new CommandRefusal('HUMAN_REQUIRED', saved
    ? 'A required signature or initial is not eligible for automatic signing. Confirm the owner’s field and give its fieldId, or hand off another signer’s field.'
    : 'A required signature is missing. Use pdf.create_signature so the owner can adopt a reusable signature.');
  const undated = emptyDates(plan.draft.fields, batch).map(({ blankId, page }) => `${blankId} (page ${page})`);
  throw new CommandRefusal('INPUT', undated.length ? `${blocker} These date boxes were left empty, so give each a value: ${undated.join(', ')}.` : blocker);
}

type FinishOptions = Pick<ReturnType<typeof fillAndSign.parse>, 'includeCertificate' | 'formValues'>;

function batchRows(plan: SigningBatchPlan, dateFieldId: string | undefined, finish?: FinishOptions) {
  const included = finish ? undefined : new Set([...plan.updates.keys(), ...plan.created.keys()]);
  return signingReviewRows(plan.draft, included, dateFieldId);
}

async function readBatch({ signing, library, requireAccess }: PdfSigningCommands, target: PdfSigningTarget, caller: CommandCaller, resolveBatch: () => SigningBatch, finish?: FinishOptions) {
  const { id, revision } = target;
  const saved = await readBatchDraft({ signing, requireAccess }, target, caller);
  const batch = resolveBatch();
  if (batch.marks && !saved && (batch.marks.fieldId || !batch.values)) throw new CommandRefusal('HUMAN_REQUIRED');
  const plan = await signing.planBatch({ id, revision, batch });
  assertBatchReady({ plan, batch, finish: Boolean(finish), saved: Boolean(saved) });
  const document = (await requirePdfEntry(library, id)).name;
  const expectedAppearance = batch.marks ? appearanceKey(saved) : undefined;
  const rows = batchRows(plan, batch.dateFieldId, finish);
  return { document, rows, revisionKey: JSON.stringify([revision, document, expectedAppearance, rows]),
    input: { id, revision, batch, expectedAppearance, chatId: caller.chatScope?.libraryChatId, values: finish?.formValues, includeCertificate: finish?.includeCertificate } };
}

function batchValues(signing: PdfSigningCommands['signing'], input: ReturnType<typeof fillSigningFields.parse>) {
  const placements = input.placements?.map((placement) => resolveBlank(signing, input.id, placement));
  return { values: input.values, placements };
}

export function registerSigningBatchCommands(ports: PdfSigningCommands) {
  const { registry, signing, requireAccess } = ports;
  const marks = (input: ReturnType<typeof applySavedSignature.parse>, caller: CommandCaller) =>
    readBatch(ports, input, caller, () => ({ marks: { fieldId: input.fieldId } }));
  const combined = (input: ReturnType<typeof fillAndSign.parse>, caller: CommandCaller) =>
    readBatch(ports, input, caller, () => ({ ...batchValues(signing, input), marks: { fieldId: input.fieldId }, dateFieldId: input.dateFieldId, finish: true }), input);
  const apply = async (input: SigningBatchTarget, caller: CommandCaller) => {
    await requireAccess(input.id, caller);
    const { draft, undo } = await signing.applyBatch(input);
    return withCommandUndo(filledDraft(draft, input.batch), undo);
  };
  registry.register(command({ output: jsonOutput,
    id: 'pdf.fill_fields', input: fillSigningFields, risk: 'local-reversible',
    example: { id: '00000000-0000-4000-8000-000000000001', revision: 1,
      values: [{ fieldId: '00000000-0000-4000-8000-000000000002', value: 'Sam Rivera' }] },
    description: 'Fill pending non-signature signing-draft fields (and optionally place+fill flat PDF blanks) without an approval card.\nUse when: populating text, date, or checkbox fields on a PDF signing draft without signing or finalizing yet.\nDon\'t use when: filling AND signing/finishing in one step (use pdf.fill_and_sign), applying saved signatures/initials (use pdf.apply_saved_signature), or filling an AcroForm without a signing draft (use pdf.fill).\nArguments: `id` (PDF UUID) and `revision` from pdf.signing_state; `values` (`[{ fieldId, value }]`) for existing fields and/or `placements` (`[{ blankId, kind, value }]` using `blankId` from pdf.find_text for flat PDFs). Dates accept clear formats; only the owner\'s own Date signed placements default to today. Another signer\'s signing-date box stays empty and cannot be dated; other dates, such as a date of birth, can be filled for any signer. A placed blank is dated only when its printed text reads as a signing date; the result lists date boxes left empty in emptyDateFields. Checkboxes take booleans.\nReturns: public signing draft `{ revision, signer, signedCopy, fields: [{ ..., completed }] }` with undo support before Finish.\nSide effects: Updates or creates fields in one undoable signing-draft revision and leaves the original PDF untouched.\nFails when: CommandRefusal(\'INPUT\') if PDF is already signed, revision is stale, or no eligible fields were supplied; ToolInputError if PDF is inaccessible; CommandRefusal(\'BUSY\') during undo.\nKeywords: fill signing fields, fill flat pdf, complete form blanks. Example requests: "fill in my name and today\'s date on this PDF draft"; "populate the blanks on this contract without signing yet".',
    apply: async (input, caller) => {
      await readBatchDraft(ports, input, caller);
      return apply({ id: input.id, revision: input.revision, batch: batchValues(signing, input) }, caller);
    }, inverse: recordedInverse,
  }));
  registry.register(command({ output: jsonOutput,
    id: 'pdf.apply_saved_signature', input: applySavedSignature, risk: 'external', requiresRendererApproval: true,
    description: 'Apply the owner\'s saved reusable signature and initials to batch-eligible pending signing fields in one approval.\nUse when: stamping the owner\'s saved signature/initials onto pending draft fields without finalizing the PDF yet (read pdf.signing_state first; if no saved mark exists, offer pdf.create_signature first).\nDon\'t use when: filling and signing+saving a final signed copy in one request (use pdf.fill_and_sign), filling non-signature fields (use pdf.fill_fields), or opening manual signing (use pdf.start_signing).\nArguments: `id` (PDF UUID) and `revision` from pdf.signing_state; optional `fieldId` (required for unassigned marks when another signer is named — ask the user which line is theirs if unclear).\nReturns: public signing draft `{ revision, signer, signedCopy, fields: [{ ..., completed }] }` with undo support.\nSide effects: applies the owner\'s saved mark to eligible draft fields after one approval (external risk, requiresRendererApproval); does not save a finalized signed PDF copy.\nFails when: CommandRefusal(\'HUMAN_REQUIRED\') if no saved signature appearance exists; CommandRefusal(\'INPUT\') if already signed, revision is stale, or no eligible fields exist; ToolInputError if PDF is inaccessible; CommandApprovalError if declined/cancelled; CommandRefusal(\'CHANGED\') if draft/appearance changed; CommandRefusal(\'BUSY\') during undo.\nKeywords: apply saved signature, stamp initials, sign pdf draft. Example requests: "apply my saved signature to this draft"; "add my initials to the signature fields".',
    approvalBinding: revisionBinding('1', 'pdf.apply_saved_signature', applySavedSignature, async (input, caller) => (await marks(input, caller)).revisionKey),
    approval: async (input, caller) => {
      const { document, rows } = await marks(input, caller);
      return { title: 'Apply saved signature', confirmLabel: 'Apply saved marks', detail: `Apply the listed saved marks in ${document}.`, rows };
    },
    apply: async (input, caller) => apply((await marks(input, caller)).input, caller), inverse: recordedInverse,
  }));
  registry.register(command({ output: jsonOutput,
    id: 'pdf.fill_and_sign', input: fillAndSign, risk: 'external', requiresRendererApproval: true,
    description: 'Fill values, apply the owner\'s saved signature/initials, and save a separate finalized signed PDF copy in one approval.\nUse when: the user asks to fill and sign, or sign and finish, a PDF (do not split a combined request into separate calls; read pdf.signing_state first).\nDon\'t use when: only filling fields without signing (use pdf.fill_fields), only stamping saved marks without finishing (use pdf.apply_saved_signature), or when the user wants to sign manually (use pdf.start_signing).\nArguments: `id` and `revision` from pdf.signing_state; `values` (pass `[]` if none), optional `placements` (using `blankId` from pdf.find_text for flat forms), optional `formValues` and `formLabels` for AcroForm fields, optional `fieldId` (needed for unassigned marks if another signer is named), optional `dateFieldId` (after the owner confirms a specific unassigned signing date is theirs, supply its ID here and its date in `values`), and optional `includeCertificate` (only when requested). Only the owner\'s own Date signed boxes are dated, a placed blank only when its printed text reads as a signing date (the result lists the rest in emptyDateFields); another signer\'s signing-date box cannot be dated, though their other dates can be filled.\nReturns: public signing draft `{ revision, signer, signedCopy, fields }` including the newly created `signedCopy` reference.\nSide effects: applies fields/marks and writes a separate signed PDF copy in Library after one owner approval (external risk, requiresRendererApproval); the original PDF stays unchanged.\nFails when: CommandRefusal(\'HUMAN_REQUIRED\') if a required signature/initial lacks an eligible saved mark (use pdf.create_signature first); CommandRefusal(\'INPUT\') if already signed, revision is stale, or required fields remain incomplete; ToolInputError if PDF is inaccessible; CommandApprovalError if declined/cancelled; CommandRefusal(\'CHANGED\') if draft/appearance changed; CommandRefusal(\'BUSY\') during undo.\nKeywords: fill and sign pdf, sign and finish, finalize signed copy. Example requests: "fill out my info and sign this NDA"; "sign this contract with my saved signature and save the signed copy".',
    approvalBinding: revisionBinding('1', 'pdf.fill_and_sign', fillAndSign, async (input, caller) => (await combined(input, caller)).revisionKey),
    approval: async (input, caller) => {
      const { document, rows } = await combined(input, caller);
      if (input.formValues && Object.keys(input.formValues).length) {
        const { fields } = await signing.inspect(input.id);
        rows.push(...formReviewRows(fields, input.formValues, input.formLabels));
      }
      return { title: 'Fill and sign PDF', confirmLabel: 'Save signed copy',
        detail: `Apply the listed changes and save a signed copy of ${document}. The original stays unchanged.${input.includeCertificate ? ' Include a signing certificate page.' : ''}`, rows };
    },
    apply: async (input, caller) => {
      const target = (await combined(input, caller)).input;
      await requireAccess(input.id, caller);
      return filledDraft(await signing.finishBatch(target, caller.actor, () => requireAccess(input.id, caller), caller.signal), target.batch);
    },
  }));
}
