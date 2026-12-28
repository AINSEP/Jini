import { z } from 'zod';
import type { PdfSigningField } from '../index.js';
import { revisionBinding, CommandRefusal, recordedInverse, withCommandUndo } from './command.js';
import { jsonOutput, command } from './command.js';
import type { CommandCaller } from './command.js';
import type { PdfSigningCommands } from './command-ports.js';
import { selectedPdfSigner } from '../workspace.js';
import { addAgentField, addSigningFields, editAgentField, finishSigning, setSigner, signingField, signingTarget, updateFieldTarget, restoreFieldTarget } from './signing-schemas.js';
import { canUseAppearance, eligibleSavedMarks, isMark, localSigningDate, signingReviewRows } from '../signing/signing-fields.js';
import { pdfFileInput } from './schemas.js';
import { requireReadyToFinish } from '../core/pdf-signing-service.js';
import { isSignedFrom } from '../signing/signing-shared.js';
import { requirePdfEntry } from '../core/pdf-library.js';
import { resolveBlank } from './signing-placements.js';
import { publicDraft, registerSigningBatchCommands } from './signing-batch-commands.js';

const detectInput = pdfFileInput.extend({ offset: z.number().int().nonnegative().optional()
  .describe('Zero-based suggestion offset. Use nextOffset from the preceding response.') });

function pagedSuggestions<T>(all: readonly T[], offset: number) {
  const suggestions = all.slice(offset, offset + 200);
  const nextOffset = offset + suggestions.length;
  return { suggestions, ...(nextOffset < all.length && { omittedSuggestions: all.length - nextOffset, nextOffset }) };
}

function editableField(fields: PdfSigningField[], fieldId: string) {
  const field = fields.find(({ id }) => id === fieldId);
  if (!field) throw new CommandRefusal('INPUT', 'The signing field was removed.');
  if (field.value) throw new CommandRefusal('INPUT', 'Only the user can clear an applied value before editing the field.');
  const { id: _id, value: _value, ...properties } = field;
  return properties;
}

function fieldAdder({ signing, requireAccess }: PdfSigningCommands) {
  return async ({ id, revision, fields }: ReturnType<typeof addSigningFields.parse>, caller: CommandCaller) => {
    await requireAccess(id, caller);
    const direct = fields.filter((field): field is ReturnType<typeof signingField.parse> => 'page' in field);
    const placed = caller.actor === 'agent' && direct.length ? await signing.placeFields(id, direct) : direct;
    const positions = placed.values();
    await requireAccess(id, caller);
    return publicDraft(await signing.update({ id, revision, change: { action: 'add',
      fields: fields.map((field) => 'blankId' in field ? resolveBlank(signing, id, field) : positions.next().value!) } }));
  };
}

function registerFieldCommands(ports: PdfSigningCommands) {
  const { registry, signing, requireAccess } = ports;
  const add = fieldAdder(ports);
  const bounds = 'Prefer blankId from pdf.find_text for an existing blank. A blankId for a printed checkbox takes only kind checkbox. For a row without a line, use pdf.detect_sign_fields. Custom bounds are fractions of the rotated page from the top-left, with a one-based page. Agent placements are adjusted to avoid printed text.';
  registry.register(command({ output: jsonOutput,
    id: 'pdf.add_field', input: addAgentField, risk: 'local-reversible',
    description: 'Add one empty signing field to a PDF signing draft for review.\nUse when: placing a single signature, initials, date, text, or checkbox field on a PDF draft.\nDon\'t use when: adding multiple fields in one revision — use pdf.add_fields instead; modifying an existing field — use pdf.update_field instead; or filling values and placing blanks in one step — use pdf.fill_fields or pdf.fill_and_sign instead.\nArguments: id (PDF ID), revision (current draft revision from pdf.signing_state), and field (either {blankId, kind, signer?, label?, required?, dateFormat?} or {page, kind, signer, required, x, y, width, height, label?, dateFormat?}; signer may be "" for signature or initials). ' + bounds + '\nReturns: Updated public signing draft (including new revision and fields array with generated field IDs).\nSide effects: Appends one empty field to the signing draft and increments revision; does not fill values or modify the original PDF file.\nFails when: PDF access is denied or input/revision/blankId is invalid (INPUT), or undo is running (BUSY).\nKeywords: add signature field, place signing box, insert PDF field.\nExamples: "Add a signature box on page 2"; "Place a date field on the blank line."',
    apply: ({ id, revision, field }, caller) => add({ id, revision, fields: [field] }, caller),
  }));
  registry.register(command({ output: jsonOutput,
    id: 'pdf.add_fields', input: addSigningFields, risk: 'local-reversible',
    description: 'Add multiple empty signing fields to a PDF signing draft in a single revision.\nUse when: placing several signing fields at once, such as initials on every page or multiple signature/date slots.\nDon\'t use when: placing a single field — use pdf.add_field instead; editing existing fields — use pdf.update_field instead; or placing blanks with values to fill immediately — use pdf.fill_fields or pdf.fill_and_sign instead.\nArguments: id (PDF ID), revision (current draft revision from pdf.signing_state), and fields (1 to maxSigningFields entries, each using blankId or explicit normalized bounds). ' + bounds + '\nReturns: Updated public signing draft with the new revision and all fields.\nSide effects: Appends all requested empty fields to the signing draft in one revision; does not apply values or alter the original PDF.\nFails when: PDF access is denied, revision is stale, or any field/blankId is invalid (INPUT); or undo is running (BUSY).\nKeywords: add multiple fields, batch signing boxes, initial every page.\nExamples: "Put an initials field at the bottom of every page"; "Add signature and date fields for both signers."',
    apply: add,
  }));
  registry.register(command({ output: jsonOutput,
    id: 'pdf.update_field', input: editAgentField, risk: 'local-reversible',
    description: 'Edit properties, position, size, kind, required flag, or signer of an empty signing field.\nUse when: moving, resizing, relabeling, changing dateFormat, or reassigning an existing signing field that has no applied value yet.\nDon\'t use when: adding new fields — use pdf.add_field or pdf.add_fields instead; removing a field — use pdf.remove_field instead; or setting the default signer for future fields — use pdf.set_signer instead.\nArguments: id (PDF ID), revision (from pdf.signing_state), fieldId (UUID from pdf.signing_state), and changes (partial field properties; pass dateFormat: null for local date format). ' + bounds + '\nReturns: Updated public signing draft with the incremented revision.\nSide effects: Updates the target field in the signing draft; does not change other fields or the original PDF.\nFails when: Field does not exist or already has an applied value (INPUT), revision/input is invalid (INPUT), or undo is running (BUSY).\nKeywords: move signature box, resize signing field, reassign signer.\nExamples: "Move the signature field slightly higher on page 1"; "Change that signing field to optional and assign it to Alex."',
    apply: async ({ id, revision, fieldId, changes }, caller) => {
      await requireAccess(id, caller);
      const current = editableField((await signing.state({ id })).draft.fields, fieldId);
      const { blank, caption: _caption, ...existing } = current;
      const properties = { ...existing, ...changes };
      const field = signingField.parse({ ...properties, dateFormat: properties.kind === 'date' ? properties.dateFormat ?? undefined : changes.dateFormat ?? undefined });
      const sameBounds = (['page', 'x', 'y', 'width', 'height'] as const).every((key) => existing[key] === field[key]);
      const [position] = caller.actor === 'agent' && (!sameBounds || existing.kind !== field.kind)
        ? await signing.placeFields(id, [{ ...field, blank: sameBounds ? blank : undefined }]) : [field];
      await requireAccess(id, caller);
      return publicDraft(await signing.update({ id, revision, change: { action: 'edit', fieldId, field: {
        ...position!, blank: sameBounds && existing.kind === field.kind ? blank : undefined,
      } } }));
    },
  }));
  registry.register(command({ output: jsonOutput,
    id: 'pdf.remove_field', input: updateFieldTarget, risk: 'local-reversible',
    description: 'Remove a placed signing field from a PDF signing draft with undo support.\nUse when: deleting an unwanted or misplaced signing field from the current draft.\nDon\'t use when: restoring a recently removed field — use pdf.undo_remove_field instead; or clearing the entire completed draft to start over — use pdf.new_signing_draft instead.\nArguments: id (PDF ID), revision (current draft revision from pdf.signing_state), and fieldId (UUID of the field to remove).\nReturns: Updated public signing draft (with recorded undo state).\nSide effects: Removes the field from the signing draft and increments revision; undoable via command undo or pdf.undo_remove_field.\nFails when: PDF access is denied, revision is stale, or fieldId is missing (INPUT); or undo is running (BUSY).\nKeywords: delete signing field, remove signature box, drop PDF field.\nExamples: "Remove the extra date field on page 3"; "Delete that misplaced signature box."',
    apply: async (input, caller) => {
      await requireAccess(input.id, caller);
      const { draft, undo } = await signing.removeField(input);
      return withCommandUndo(publicDraft(draft), undo);
    }, inverse: recordedInverse,
  }));
  registry.register(command({ output: jsonOutput,
    id: 'pdf.undo_remove_field', input: restoreFieldTarget, risk: 'local-reversible',
    description: 'Restore a recently removed signing field to the unchanged PDF signing draft.\nUse when: undoing an accidental pdf.remove_field before any further edits change the draft.\nDon\'t use when: removing a field — use pdf.remove_field instead; or creating a brand-new field — use pdf.add_field instead.\nArguments: id (PDF ID) and fieldId (previous UUID of the removed signing field).\nReturns: Updated public signing draft with the restored field.\nSide effects: Re-inserts the removed field into the signing draft if the draft has not changed since removal.\nFails when: PDF access is denied, fieldId cannot be restored, or the draft changed after removal (INPUT); or undo is running (BUSY).\nKeywords: undo remove field, restore signature box, recover deleted field.\nExamples: "Bring back the signature field I just removed"; "Undo deleting that date box."',
    apply: async (input, caller) => {
      await requireAccess(input.id, caller);
      return publicDraft(await signing.restoreField(input));
    },
  }));
}
export function registerSigningCommands(ports: PdfSigningCommands) {
  registerFieldCommands(ports);
  registerSigningDetails(ports);
  registerSigningBatchCommands(ports);
  registerNewSigningDraft(ports);
  registerFinishSigning(ports);
}

function registerSigningDetails({ registry, signing, library, requireAccess }: PdfSigningCommands) {
  registry.register(command({ output: jsonOutput,
    id: 'pdf.signing_state', input: pdfFileInput, risk: 'read',
    description: 'Read a PDF’s signing draft state, fields, AcroForm widgets, calendar date, and saved-signature eligibility.\nUse when: inspecting field IDs, draft revision, completion status, signers, AcroForm widgets, or whether saved marks can be applied before any signing edit.\nDon\'t use when: detecting candidate blank signing regions from page text — use pdf.detect_sign_fields instead; searching arbitrary text or lines — use pdf.find_text instead; or filling/signing values — use pdf.fill_fields or pdf.fill_and_sign instead.\nArguments: id (PDF Library ID).\nReturns: For signed copies, {signedCopy, finalized: true, note}; otherwise public draft fields (with canApplySavedSignature and canApplySavedSignatureInBatch), revision, acroFormFields, today (YYYY-MM-DD), savedSigner, selectedSigner, and assignedSigners.\nSide effects: None; read-only.\nFails when: PDF access is denied or id is invalid (INPUT), or inspection fails with a non-INPUT error.\nKeywords: signing status, check signature fields, PDF draft state.\nExamples: "What signature fields are on this PDF?"; "Check if this contract is ready to sign."',
    apply: async ({ id }, caller) => {
      await requireAccess(id, caller);
      const document = await library.entry({ id });
      if (document?.signed) return { signedCopy: document, finalized: true,
        note: 'This is a signed copy. Use pdf.inspect to read it, or open the original to work on the signing draft.' };
      // A PDF without readable AcroForm fields still has signing state; any non-Error failure is unexpected.
      const inspection = await signing.inspect(id).catch((error: unknown) => {
        if (error instanceof CommandRefusal && error.code === 'INPUT') return undefined;
        throw error;
      });
      const acroFormFields = (inspection?.fields ?? []).map(({ value: _value, ...field }) => field);
      await requireAccess(id, caller);
      const { draft, saved } = await signing.state({ id });
      await requireAccess(id, caller);
      const state = publicDraft(draft);
      const batchIds = new Set(eligibleSavedMarks(draft.fields, saved).map(({ id }) => id));
      const fields = state.fields.map((field) => ({ ...field,
        canApplySavedSignature: !draft.signedCopy && !field.completed && isMark(field.kind) && canUseAppearance(field.signer, saved),
        canApplySavedSignatureInBatch: !draft.signedCopy && batchIds.has(field.id),
      }));
      const today = caller.chatScope?.workspace?.timeZone
        ? new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeZone: caller.chatScope.workspace.timeZone }).format(new Date())
        : localSigningDate(new Date().toISOString());
      return { ...state, fields, acroFormFields, today, savedSigner: saved?.name,
        selectedSigner: selectedPdfSigner(draft), assignedSigners: [...new Set(draft.fields.map(({ signer }) => signer))] };
    },
  }));
  registry.register(command({ output: jsonOutput,
    id: 'pdf.detect_sign_fields', input: detectInput, risk: 'read',
    description: 'Detect candidate signature and signing-date locations from PDF text labels and AcroForm widgets.\nUse when: finding clear writing areas on a PDF (including rows without ruled lines) to place new signing fields.\nDon\'t use when: reading already-placed signing fields and completion status — use pdf.signing_state instead; or searching for specific text or ruled blanks — use pdf.find_text instead.\nArguments: id (PDF Library ID); optional offset (zero-based suggestion offset; use nextOffset from the preceding result).\nReturns: {documentName, ...publicDraft, suggestions} where each suggestion has kind and normalized bounds ready for pdf.add_fields, alongside current fields and draft revision. Each response lists up to 200 suggestions. When more remain, omittedSuggestions counts them and nextOffset continues the list.\nSide effects: None; read-only.\nFails when: PDF access is denied or id is invalid (INPUT), or command is unavailable (UNAVAILABLE).\nKeywords: find signature lines, detect sign spots, auto-locate signature.\nExamples: "Find where I need to sign on this PDF"; "Detect the signature and date areas in this form."',
    apply: async ({ id, offset = 0 }, caller) => {
      await requireAccess(id, caller);
      const suggestions = await signing.detect({ id });
      const { name } = await requirePdfEntry(library, id);
      const { draft } = await signing.state({ id });
      await requireAccess(id, caller);
      return { documentName: name, ...publicDraft(draft), ...pagedSuggestions(suggestions, offset) };
    },
  }));
  registry.register(command({ output: jsonOutput,
    id: 'pdf.set_signer', input: setSigner, risk: 'local-reversible',
    description: 'Set or clear the active signer name for newly added fields in a PDF signing draft.\nUse when: selecting who new signing fields will be assigned to in the signing panel, or clearing the signer name with null.\nDon\'t use when: changing the signer of an already-placed field — use pdf.update_field instead; or reading the currently selected signer — use pdf.signing_state instead.\nArguments: id (PDF ID), revision (current draft revision from pdf.signing_state), and signer (trimmed signer name up to 120 chars, or null to clear).\nReturns: Updated public signing draft with the new revision and selected signer.\nSide effects: Updates the draft’s active signer for future fields and the signing panel; does not reassign existing fields.\nFails when: PDF access is denied, revision is stale, or signer fails validation (INPUT); or undo is running (BUSY).\nKeywords: choose signer, set signer name, switch PDF signer.\nExamples: "Set the signer name to Jordan Lee"; "Clear the selected signer in the signing panel."',
    apply: async ({ id, revision, signer }, caller) => {
      await requireAccess(id, caller);
      return publicDraft(await signing.update({ id, revision, change: { action: 'signer', signer } }));
    },
  }));
}

function registerNewSigningDraft({ registry, signing, requireAccess }: PdfSigningCommands) {
  registry.register(command({ output: jsonOutput,
    id: 'pdf.new_signing_draft', input: signingTarget, risk: 'local-reversible',
    example: { id: '00000000-0000-4000-8000-000000000001', revision: 4 },
    description: 'Start a fresh empty signing draft on an original PDF after a signed copy was already saved.\nUse when: the user explicitly wants to sign the original PDF again from a clean draft.\nDon\'t use when: editing the active unfinished draft — use pdf.add_field, pdf.update_field, or pdf.remove_field instead; or finishing a completed draft — use pdf.finish_signing instead.\nArguments: id (original PDF ID, not the signed copy) and revision (current revision from pdf.signing_state).\nReturns: New empty public signing draft (with recorded undo state).\nSide effects: Resets the signing draft on the original PDF to empty; keeps the original file, previously saved signed copy, and saved signature intact; does not apply marks; undoable.\nFails when: PDF access is denied, revision is stale, or draft cannot be reset (INPUT); or undo is running (BUSY).\nKeywords: sign again, new signing draft, reset signed PDF draft.\nExamples: "Start a fresh signing draft so I can sign this contract again"; "Clear the old completed draft on the original PDF."',
    apply: async (input, caller) => {
      await requireAccess(input.id, caller);
      const { draft, undo } = await signing.newDraft(input);
      return withCommandUndo(publicDraft(draft), undo);
    }, inverse: recordedInverse,
  }));
}

function registerFinishSigning({ registry, signing, library, requireAccess }: PdfSigningCommands) {
  registry.register(command({ output: jsonOutput,
    id: 'pdf.finish_signing', input: finishSigning, risk: 'external',
    description: 'Request approval to finalize and save a signed copy of an already-completed PDF signing draft.\nUse when: every required field on the draft is already filled/signed and the user is ready to save the signed PDF copy.\nDon\'t use when: filling text fields or applying saved signatures and saving in one approval — use pdf.fill_and_sign instead; or letting the user sign manually in the viewer — use pdf.start_signing instead.\nArguments: id (PDF ID), revision (current revision from pdf.signing_state), optional includeCertificate (boolean, defaults false), and optional values (viewer-only local form edits; disallowed for agent callers).\nReturns: Finalized public signing draft referencing the saved signed copy.\nSide effects: Prompts for external approval when called by an agent, then saves a new signed PDF copy in Office › PDFs; leaves the original PDF unmodified.\nFails when: Draft revision changed, draft is not ready to finish, or agent passes values (INPUT); user declines or cancels approval (CommandApprovalError / CHANGED); or undo is running (BUSY).\nKeywords: finish signing, save signed PDF, finalize contract.\nExamples: "Save the signed copy of this PDF"; "Finish signing and include a certificate page."',
    riskFor: (_input, { actor }) => actor === 'user' ? 'local-reversible' : 'external',
    approvalBinding: revisionBinding('1', 'pdf.finish_signing', finishSigning, async ({ id, revision, values }, caller) => {
      await requireAccess(id, caller);
      const { draft } = await signing.state({ id });
      // A repeat of the Finish that signed the draft returns that copy.
      if (draft.revision !== revision && !isSignedFrom(draft, revision)) throw new CommandRefusal('INPUT', 'The signing draft changed. Reload it and try again.');
      requireReadyToFinish(draft, caller.actor);
      if (values) throw new CommandRefusal('INPUT', 'The user must finish from the viewer to include local form edits.');
      return JSON.stringify([draft.revision, (await requirePdfEntry(library, id)).name]);
    }),
    approval: async ({ id, includeCertificate }) => {
      const { draft } = await signing.state({ id });
      const { name } = await requirePdfEntry(library, id);
      return { title: 'Finish signing', confirmLabel: 'Save signed copy',
        detail: draft.signedCopy ? `The signed copy of ${name} is already saved. Confirming returns it without saving another.`
          : `Save a signed copy of ${name} in Office › PDFs.${includeCertificate ? ' Include a signing certificate page.' : ''}`,
        rows: signingReviewRows(draft) };
    },
    apply: async (input, caller) => {
      await requireAccess(input.id, caller);
      return publicDraft(await signing.finish({ ...input, chatId: caller.chatScope?.libraryChatId }, caller.actor, caller.signal));
    },
  }));
}
