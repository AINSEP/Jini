import { randomUUID } from 'node:crypto';
import { CommandRefusal } from './command.js';
import type { PdfSignatureResponse } from '../workspace.js';
import { pdfSigningLabels } from '../index.js';
import { z } from 'zod';
import { isMark, ownSigningDates, sameSigner } from '../signing/signing-fields.js';
import { command, jsonOutput, nativeOutput, type CommandCaller } from './command.js';
import type { PdfSigningCommands, PdfViews } from './command-ports.js';
import { requirePdfEntry } from '../core/pdf-library.js';
import { appearance, signingTarget, updateFieldTarget } from './signing-schemas.js';
import { pdfFileInput } from './schemas.js';

type Ports = PdfSigningCommands & { signaturePromptTimeoutMs?: number | undefined; views: PdfViews; show: (caller: CommandCaller, page: string) => void };

function choiceContext(caller: CommandCaller) {
  const choose = caller.chatScope?.chooseInChat;
  if (!choose || !caller.signal) throw new CommandRefusal('HUMAN_REQUIRED');
  return { choose, signal: caller.signal };
}

function openPdf(caller: CommandCaller, id: string) {
  const workspace = caller.chatScope?.workspace;
  return (workspace?.page === 'pdfs' && workspace.recordId === id)
    || (workspace?.viewer?.active?.preview === 'pdf' && workspace.viewer.active.id === id);
}

type Target = { id: string; revision: number };
type SignatureRequest = { requestId: string; save: (answer: PdfSignatureResponse) => Promise<{ saved: boolean }> };
type PendingRequests = Map<string, SignatureRequest>;

function readDraft({ signing, requireAccess }: Pick<Ports, 'signing' | 'requireAccess'>) {
  return async ({ id, revision }: Target, caller: CommandCaller) => {
    await requireAccess(id, caller);
    const state = await signing.state({ id });
    if (state.draft.revision !== revision || state.draft.signedCopy) throw new CommandRefusal('INPUT', 'The signing draft changed. Reload it and try again.');
    return state;
  };
}

function questionField({ draft, saved }: Awaited<ReturnType<ReturnType<typeof readDraft>>>, fieldId: string) {
  const field = draft.fields.find(({ id }) => id === fieldId);
  if (!field || field.value || isMark(field.kind)) throw new CommandRefusal('INPUT', 'Choose an empty non-signature field.');
  // The signing batch will supply today's date, so asking for it here would duplicate that work.
  if (ownSigningDates(draft, saved)(field)) throw new CommandRefusal('INPUT', 'This signing date will be filled automatically by pdf.fill_and_sign.');
  return field;
}

function registerFieldQuestion({ registry, library }: Ports, current: ReturnType<typeof readDraft>) {
  registry.register(command({ output: jsonOutput, id: 'pdf.ask_field_value', input: updateFieldTarget, risk: 'read',
    description: 'Prompt the user with an inline chat card to supply an unknown value for one empty non-signature PDF signing field.\nUse when: Filling a PDF signing draft and a required text or checkbox field value cannot be inferred from the chat, PDF, memory, or today’s date. Signing dates that pdf.fill_and_sign will fill automatically do not require a prompt.\nDon\'t use when: Writing the answered value into the draft — use pdf.fill_fields or pdf.fill_and_sign instead; creating a signature or initials mark — use pdf.create_signature instead; reading current field values and IDs — use pdf.signing_state instead.\nArguments: id (required PDF file UUID from pdf.list/pdf.signing_state), revision (required latest signing draft revision from pdf.signing_state), fieldId (required UUID of an empty non-signature field from pdf.signing_state).\nReturns: Object { status: "answered", fieldId, value } (string for text fields, boolean for checkboxes) or { status: "cancelled" }.\nSide effects: Displays an inline prompt card in chat and waits for the user’s reply. Does not edit the signing draft.\nFails when: Throws CommandRefusal with code INPUT if the draft revision changed, the PDF is already signed, or fieldId is missing, already filled, a signature/initials mark, or a signing date filled automatically by pdf.fill_and_sign; HUMAN_REQUIRED if inline chat choice is unavailable; or UNAVAILABLE if disabled.\nKeywords: ask pdf field value, prompt signing answer, fill unknown pdf field. Examples: "Ask me what to put in the company name field on this PDF"; "Prompt me whether to check the box on page 2".',
    apply: async (input, caller) => {
      const field = questionField(await current(input, caller), input.fieldId);
      const { choose, signal } = choiceContext(caller);
      const options = field.kind === 'checkbox' ? [{ label: 'Checked', value: 'yes' }, { label: 'Unchecked', value: 'no' }] : undefined;
      const { name } = await requirePdfEntry(library, input.id);
      const answer = await choose({ title: 'Signing field value', signal, options,
        prompt: `${name} · ${field.label ?? pdfSigningLabels[field.kind]} · Page ${field.page}${field.signer ? ` · ${field.signer}` : ''}` });
      await current(input, caller);
      const value = answer && ('text' in answer ? answer.text : answer.choice === 'yes');
      return value === undefined ? { status: 'cancelled' } : { status: 'answered', fieldId: field.id, value };
    },
  }));
}

function signatureLifetime(callerSignal: AbortSignal, timeoutMs?: number) {
  if (timeoutMs === undefined) return { signal: callerSignal, clearDeadline: () => {} };
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), timeoutMs);
  return { signal: AbortSignal.any([callerSignal, deadline.signal]), clearDeadline: () => clearTimeout(timer) };
}

async function confirmSignature({ choose, signal, name }: {
  choose: ReturnType<typeof choiceContext>['choose']; signal: AbortSignal; name: string;
}) {
  if (signal.aborted) return false;
  type Answer = Awaited<ReturnType<typeof choose>>;
  const answer = await new Promise<Answer>((resolve, reject) => {
    // A host may still be waiting for a chat response after the request's lifetime ends.
    const stop = () => resolve(undefined);
    signal.addEventListener('abort', stop, { once: true });
    void Promise.resolve().then(() => choose({ title: 'No saved signature', prompt: name,
      signal, options: [{ label: 'Create your signature once', value: 'create' }, { label: 'Stop signing', value: 'stop' }] }))
      .then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
  return !signal.aborted && answer && 'choice' in answer && answer.choice === 'create';
}

function createSignatureAction(ports: Ports, current: ReturnType<typeof readDraft>, pending: PendingRequests) {
  return async (input: Target, caller: CommandCaller) => {
    const { id } = input;
    const before = await current(input, caller);
    // Flat PDF marks exist only in the proposed batch until approval. Adoption can precede placement.
    if (before.saved || pending.has(id)) throw new CommandRefusal('INPUT', 'No new reusable signature is needed for this draft.');
    const { choose, signal: callerSignal } = choiceContext(caller);
    const { name } = await requirePdfEntry(ports.library, id);
    const { signal, clearDeadline } = signatureLifetime(callerSignal, ports.signaturePromptTimeoutMs);
    try {
      if (!await confirmSignature({ choose, signal, name })) return { status: 'cancelled' };
      if ((await current(input, caller)).saved || pending.has(id)) throw new CommandRefusal('INPUT', 'The saved signature changed. Review the draft again.');
      const marks = before.draft.fields.filter((field) => isMark(field.kind) && !field.value);
      const saved = await waitForSignature({ ports, input, caller, current, pending, signers: assignedSigners(marks), signal });
      return { status: saved ? 'saved' : 'cancelled' };
    } finally {
      clearDeadline();
    }
  };
}

function registerSignatureChoice(ports: Ports, current: ReturnType<typeof readDraft>, pending: PendingRequests) {
  const { registry } = ports;
  registry.register(command({ output: jsonOutput, id: 'pdf.create_signature', input: signingTarget, risk: 'local-reversible',
    description: 'Offer to let the owner create and save their reusable signature once in the PDF viewer when no saved signature mark exists.\nUse when: The owner asked to sign a PDF but pdf.signing_state shows no saved signature; if status returns "saved", immediately reread pdf.signing_state and continue the original signing request (do not proceed on "cancelled"). Hosts can set a deadline for the prompt.\nDon\'t use when: Applying an already-saved signature to fields — use pdf.apply_saved_signature or pdf.fill_and_sign instead; asking for a non-signature text or checkbox value — use pdf.ask_field_value instead.\nArguments: id (required PDF file UUID from pdf.list/pdf.signing_state), revision (required latest signing draft revision from pdf.signing_state).\nReturns: Object { status: "saved" } if the owner created and adopted a signature, or { status: "cancelled" } if they stopped or the host’s optional deadline elapsed. By default, there is no deadline.\nSide effects: Shows an inline confirmation card, opens the PDF viewer signature adoption UI, and saves the owner’s adopted signature appearance when completed. Does not finalize or place marks on the PDF.\nFails when: Throws CommandRefusal with code INPUT if the draft revision changed, the PDF is already signed, a saved signature already exists, or a signature request is already pending; HUMAN_REQUIRED if inline chat choice is unavailable; BUSY while undoing; or UNAVAILABLE if disabled.\nKeywords: create pdf signature, adopt reusable signature, draw signature once. Examples: "Help me create my signature so I can sign this PDF"; "Set up my saved signature for this contract".',
    apply: createSignatureAction(ports, current, pending),
  }));
}

function assignedSigners(marks: readonly { signer: string }[]) {
  return marks.some(({ signer }) => !signer) ? [] : [...new Set(marks.map(({ signer }) => signer))];
}

function waitForSignature({ ports: { signing, views, show }, input, caller, current, pending, signers, signal }: {
  ports: Ports; input: Target; caller: CommandCaller; current: ReturnType<typeof readDraft>; pending: PendingRequests; signers: string[]; signal: AbortSignal;
}) {
  const { id } = input;
  const lifetime = signal;
  const requestId = randomUUID();
  return new Promise<boolean>((resolve, reject) => {
    // Saving awaits the store, so an abort or a second answer can arrive while one is still being saved.
    let settled = false;
    let answering = false;
    let committing = false;
    const stop = () => {
      // Adoption has no abortable store operation. Report the actual outcome once it settles.
      if (!committing) finish(false);
    };
    const finish = (saved: boolean) => {
      if (settled) return;
      settled = true;
      lifetime.removeEventListener('abort', stop);
      pending.delete(id);
      views.update(id, { signatureRequest: undefined });
      resolve(saved);
    };
    if (lifetime.aborted) { resolve(false); return; }
    lifetime.addEventListener('abort', stop, { once: true });
    const answer = async ({ appearance }: PdfSignatureResponse) => {
      lifetime.throwIfAborted();
      if (!appearance) { finish(false); return { saved: false }; }
      if ((await current(input, caller)).saved) throw new CommandRefusal('INPUT', 'The saved signature changed. Review the draft again.');
      if (signers.length && !signers.some((signer) => sameSigner(signer, appearance.name))) throw new CommandRefusal('INPUT', 'Enter the name assigned to your signing field.');
      lifetime.throwIfAborted();
      committing = true;
      try {
        await signing.adopt({ appearance });
        finish(true);
        return { saved: true };
      } finally {
        committing = false;
        // On a failed save, close any request that expired during the store write.
        if (lifetime.aborted) stop();
      }
    };
    pending.set(id, { requestId, save: async (response) => {
      if (answering) throw new CommandRefusal('INPUT', 'This signature request is no longer available.');
      answering = true;
      try { return await answer(response); }
      finally { answering = false; }
    } });
    try {
      views.update(id, { signatureRequest: { requestId, signers } });
      if (!openPdf(caller, id)) show(caller, `pdfs/${id}`);
    } catch (error) {
      // The request could not be shown: clear it and fail the turn instead of reporting a silent "not saved".
      settled = true;
      lifetime.removeEventListener('abort', stop);
      pending.delete(id);
      reject(error);
    }
  });
}

export function registerSigningQuestions(ports: Ports) {
  const { registry, signaturePromptTimeoutMs } = ports;
  // Node timers overflow above this value and would expire the prompt immediately.
  if (signaturePromptTimeoutMs !== undefined && !(Number.isInteger(signaturePromptTimeoutMs)
    && signaturePromptTimeoutMs > 0 && signaturePromptTimeoutMs <= 2_147_483_647)) {
    throw new Error('signaturePromptTimeoutMs must be an integer between 1 and 2147483647 milliseconds.');
  }
  const pending: PendingRequests = new Map();
  const current = readDraft(ports);
  registerFieldQuestion(ports, current);
  registerSignatureChoice(ports, current, pending);
  registry.register(command({ ...nativeOutput, id: 'pdf.signingRespond', risk: 'local-reversible',
    humanStep: { reason: 'human-signature', hint: 'Type or draw your own reusable signature in the PDF viewer.', assistedBy: 'pdf.create_signature' },
    description: 'Complete or cancel an owner-only reusable signature creation request from the PDF viewer.\nUse when: Called by the PDF viewer UI after the owner types or draws their signature appearance (or cancels with appearance: null) during a pdf.create_signature flow.\nDon\'t use when: Acting as the chat assistant — this command is UI-only and human-only; call pdf.create_signature to initiate signature adoption instead.\nArguments: id (required PDF file UUID), requestId (required UUID of the active signature request), appearance (required adopted signature appearance object or null to cancel).\nReturns: Object { saved: boolean }.\nSide effects: Adopts and stores the owner’s reusable signature appearance when non-null and resolves the waiting pdf.create_signature request.\nFails when: Throws CommandRefusal with code HUMAN_REQUIRED if called by the agent, INPUT if no matching pending requestId exists, a saved signature already appeared, or the entered name does not match assigned signers, BUSY while undoing, or UNAVAILABLE if disabled.\nKeywords: submit drawn signature, save signature artwork, respond signature prompt. Examples: "Save the signature I drew in the PDF viewer"; "Cancel the signature creation prompt".',
    input: pdfFileInput.extend({ requestId: z.uuid(), appearance: appearance.nullable() }),
    apply: (input) => {
      const waiting = pending.get(input.id);
      if (!waiting || waiting.requestId !== input.requestId) throw new CommandRefusal('INPUT', 'This signature request is no longer available.');
      return waiting.save(input);
    },
  }));
}
