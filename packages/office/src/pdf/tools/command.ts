import type { Translate } from '@jini-ai/core/text';
import { z } from 'zod';
import type { Inverse } from './output.js';

import { CommandApprovalError, CommandRefusal } from '../command-errors.js';
export { CommandRefusal } from '../command-errors.js';
export { jsonOutput, jsonResult, recordedInverse, withCommandUndo } from './output.js';
export { revisionBinding } from './revision-reader.js';

export type CommandCaller = {
  actor: 'user' | 'agent';
  signal?: AbortSignal | undefined;
  translate?: Translate | undefined;
  chatScope?: { libraryChatId?: string; openPage?: (page: string) => void;
    chooseInChat?: (input: { title: string; prompt: string; signal: AbortSignal; options?: { label: string; value: string }[] | undefined }) =>
      Promise<{ text: string } | { choice: string } | undefined>;
    workspace?: { timeZone?: string; page?: string; recordId?: string; viewer?: { active?: { preview?: string; id: string } } } };
};
export type Target = { kind: string; id: string; version: string };
export type ApprovalBinding<C> = {
  definitionVersion: string;
  freshness: { kind: 'revision'; readRevision(caller: C, inputJson: string): Promise<readonly Target[]> };
};
type Risk = 'read' | 'local-reversible' | 'bulk' | 'external';
type ReviewResult = boolean | { accepted: boolean; reason?: 'declined' | 'expired' };
type Approval = { title: string; confirmLabel: string; detail: string; rows?: unknown[] };

export interface PdfCommandDefinition<Input extends z.ZodType = z.ZodType> {
  id: string;
  input: Input;
  output: z.ZodType;
  uiOnly?: boolean;
  outputSchema?: Record<string, unknown>;
  humanStep?: { reason: string; hint: string; assistedBy?: string };
  inputSchema?: Record<string, unknown>;
  description: string;
  risk: Risk;
  example?: unknown;
  requiresRendererApproval?: true;
  approvalBinding?: ApprovalBinding<CommandCaller>;
  riskFor?: (input: z.output<Input>, caller: CommandCaller) => Risk;
  approval?: (input: z.output<Input>, caller: CommandCaller) => Approval | Promise<Approval>;
  inverse?: (input: z.output<Input>, caller: CommandCaller) => (output: unknown, raw: unknown) => Inverse | undefined;
  apply(input: z.output<Input>, caller: CommandCaller): unknown;
}

export interface PdfToolRegistry {
  register<Input extends z.ZodType>(definition: PdfCommandDefinition<Input>): void;
}

export type DesktopRegistry = PdfToolRegistry;
export const nativeOutput = { output: z.unknown(), outputSchema: {}, uiOnly: true } as const;
export const command = <Input extends z.ZodType>(definition: PdfCommandDefinition<Input>) => definition;


export async function runPdfCommand<Input extends z.ZodType>(
  definition: PdfCommandDefinition<Input>,
  raw: unknown,
  caller: CommandCaller,
  review?: (copy: Approval) => Promise<ReviewResult>,
) {
  // Native bridge tools run only in the authenticated renderer session.
  if (definition.uiOnly && caller.actor !== 'user') throw new CommandRefusal('HUMAN_REQUIRED', 'Open this action in the PDF viewer.');
  const parsed = definition.input.safeParse(raw);
  if (!parsed.success) throw new CommandRefusal('INPUT', parsed.error.message);
  caller.signal?.throwIfAborted();
  const input = parsed.data;
  const needsApproval = requiresReview(definition, input, caller);
  if (needsApproval) await reviewPdfCommand({ definition, input, caller, review });
  const inverse = definition.inverse?.(input, caller);
  const result = await definition.apply(input, caller);
  const output = definition.output.parse(result);
  return { output, inverse: inverse?.(output, result) };
}

function requiresReview<Input extends z.ZodType>(definition: PdfCommandDefinition<Input>, input: z.output<Input>, caller: CommandCaller) {
  return definition.requiresRendererApproval || (definition.riskFor?.(input, caller) ?? definition.risk) === 'external';
}

async function reviewPdfCommand<Input extends z.ZodType>({ definition, input, caller, review }: {
  definition: PdfCommandDefinition<Input>;
  input: z.output<Input>;
  caller: CommandCaller;
  review: ((copy: Approval) => Promise<ReviewResult>) | undefined;
}) {
  const binding = definition.approvalBinding;
  const json = JSON.stringify(input);
  // Read before requesting review so stale input returns the original INPUT error.
  const before = await binding?.freshness.readRevision(caller, json);
  if (!review || !definition.approval) throw new CommandRefusal('HUMAN_REQUIRED');
  const decision = await review(await definition.approval(input, caller));
  // A transport cancellation can arrive alongside an accepted review.
  if (caller.signal?.aborted) throw new CommandApprovalError('cancelled', { translate: caller.translate });
  assertApproval(decision, caller.translate);
  const after = await binding?.freshness.readRevision(caller, json).catch(() => undefined);
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    throw new CommandRefusal('CHANGED', 'The signing draft, appearance or file changed during approval. Review it again.');
  }
}

function assertApproval(decision: ReviewResult, translate: Translate | undefined): void {
  if (typeof decision === 'boolean') {
    if (!decision) throw new CommandApprovalError('declined', { unspecifiedReason: true, translate });
    return;
  }
  if (decision.accepted !== true) {
    throw new CommandApprovalError(decision.reason ?? 'declined', { unspecifiedReason: decision.reason === undefined, translate });
  }
}
