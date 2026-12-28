import { z } from 'zod';
import type { Interrupt } from '@ag-ui/core';
import { approvalArgumentLabel } from '@jini-ai/core';
import type { FormOption, QuestionForm } from '../question-form/types.js';

type Empty = Record<string, never>;
const MAX_BATCH_ITEMS = 32;
const MAX_CHOICES = 4;
const MAX_TEXT_CHARS = 512;
// A full review can contain 48,000 characters of two UTF-16 units each.
const MAX_DETAIL_UNITS = 96_000;
export const APPROVAL_CARD_REOPEN_TTL_MS = 5 * 60_000;
const id = z.string().max(128).refine(value => value.trim().length > 0);
const text = z.string().max(MAX_TEXT_CHARS).refine(value => value.trim().length > 0);
const optionList = <T extends z.ZodType>(schema: T) => z.array(schema).min(1).max(MAX_CHOICES).readonly();
const choiceField = z.strictObject({
  type: z.literal('string'), title: text.optional(), description: text.optional(), default: text.optional(),
  enum: optionList(text).optional(), oneOf: optionList(z.strictObject({ const: text, title: text })).optional(),
}).refine(field => Boolean(field.enum) !== Boolean(field.oneOf));
const requestedSchemaShape = z.strictObject({
  type: z.literal('object'), properties: z.record(id, choiceField), required: z.tuple([id]).readonly(),
});
const presentationShape = {
  danger: z.boolean().optional(),
  toolId: id.optional(),
  title: text.optional(),
  summary: text.optional(),
  detail: z.strictObject({ label: text, value: z.string().max(MAX_DETAIL_UNITS) }).optional(),
  facts: z.array(z.strictObject({ label: text, value: text })).max(8).readonly().optional(),
};
const cardSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('batch'), id,
    items: z.array(z.strictObject({ id, target: text, ...presentationShape })).min(1).max(MAX_BATCH_ITEMS).readonly() }),
  z.strictObject({ kind: z.literal('choice'), id, target: text, ...presentationShape,
    requestedSchema: requestedSchemaShape, allowCustom: z.boolean().optional() }),
]);
const answerSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('batch'), decisions: z.array(z.strictObject({ id,
    decision: z.enum(['allow', 'deny']) })).min(1).max(MAX_BATCH_ITEMS).readonly() }),
  z.strictObject({ kind: z.literal('choice'), value: text }),
]);

export type ApprovalCardRequest = z.infer<typeof cardSchema>;
export type ApprovalCardAnswer = z.infer<typeof answerSchema>;
export type ApprovalCardReopenResult =
  | { readonly status: 'reopened'; readonly card: ApprovalCardRequest }
  | { readonly status: 'changed'; readonly message: string }
  | { readonly status: 'unavailable' };
export interface AgUiApprovalCardAnswerer {
  answerCard(required: { cardId: string; answer: ApprovalCardAnswer }, optional?: Empty): Promise<boolean>;
}
export interface AgUiApprovalCardReopener {
  reopenCard(required: { cardId: string }, optional?: Empty): Promise<ApprovalCardReopenResult>;
}

interface ChoiceField {
  field: string;
  title?: string | undefined;
  description?: string | undefined;
  options: FormOption[];
}

function unique(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}

/** The supported flat elicitation subset contains one required single-select string field. */
export function readApprovalChoiceSchema(
  { requestedSchema }: { requestedSchema: unknown }, _optional: Empty = {},
): ChoiceField | undefined {
  const parsed = requestedSchemaShape.safeParse(requestedSchema);
  if (!parsed.success) return undefined;
  const { properties, required: [field] } = parsed.data;
  if (Object.keys(properties).length !== 1 || !Object.hasOwn(properties, field)) return undefined;
  const { title, description, default: preferred, oneOf, enum: values } = properties[field]!;
  const options = oneOf?.map(option => ({ value: option.const, label: option.title }))
    ?? values!.map(value => ({ value, label: value }));
  if (!unique(options.map(option => option.value))) return undefined;
  if (preferred !== undefined && !options.some(option => option.value === preferred)) return undefined;
  return { field, title, description, options };
}

/** Reject oversize cards, never silently change the server's offered choices. */
function cardChoiceField(card: Extract<ApprovalCardRequest, { kind: 'choice' }>): ChoiceField | undefined {
  const field = readApprovalChoiceSchema({ requestedSchema: card.requestedSchema });
  const limit = card.allowCustom ? MAX_CHOICES - 1 : MAX_CHOICES;
  return field && field.options.length <= limit ? field : undefined;
}

export function readApprovalCardRequest({ value }: { value: unknown }, _optional: Empty = {}): ApprovalCardRequest | undefined {
  const parsed = cardSchema.safeParse(value);
  if (!parsed.success) return undefined;
  const card = parsed.data;
  const valid = card.kind === 'batch' ? unique(card.items.map(item => item.id)) : Boolean(cardChoiceField(card));
  return valid ? card : undefined;
}

/** Use the ordinary question renderer, but keep recommended options unselected until a user acts. */
export function createApprovalChoiceForm(
  { card }: { card: Extract<ApprovalCardRequest, { kind: 'choice' }> }, _optional: Empty = {},
): QuestionForm | undefined {
  const field = cardChoiceField(card);
  if (!field) return undefined;
  return { id: card.id, title: card.title ?? card.target, questions: [{
    // A server-defined field name is data, not a key in the form renderer's local state.
    id: 'answer', label: field.title ?? approvalArgumentLabel({ segments: field.field.split('.') }), type: 'radio',
    options: field.options.map(option => card.danger && option.value === 'allow' ? { ...option, danger: true } : option),
    required: true, recommendFirst: true, allowCustom: card.allowCustom === true,
    customInput: 'checkbox', customMaxLength: MAX_TEXT_CHARS,
    ...(field.description === undefined ? {} : { help: field.description }),
  }] };
}

function batchMatches({ card, answer }: {
  card: Extract<ApprovalCardRequest, { kind: 'batch' }>; answer: Extract<ApprovalCardAnswer, { kind: 'batch' }>;
}): boolean {
  if (card.items.length !== answer.decisions.length) return false;
  const answeredIds = new Set(answer.decisions.map(decision => decision.id));
  return card.items.every(item => answeredIds.has(item.id));
}

function choiceMatches({ card, value }: { card: Extract<ApprovalCardRequest, { kind: 'choice' }>; value: string }): boolean {
  const field = cardChoiceField(card);
  return Boolean(field && (card.allowCustom || field.options.some(option => option.value === value)));
}

/** Whole-card validation is repeated at the owner-bound server claim before consuming the pause. */
export function readApprovalCardAnswer(
  { card, payload }: { card: ApprovalCardRequest; payload: unknown }, _optional: Empty = {},
): ApprovalCardAnswer | undefined {
  const parsed = answerSchema.safeParse(payload);
  if (!parsed.success) return undefined;
  const answer = parsed.data;
  if (answer.kind === 'batch' && card.kind === 'batch') return batchMatches({ card, answer }) ? answer : undefined;
  if (answer.kind === 'choice' && card.kind === 'choice') return choiceMatches({ card, value: answer.value }) ? answer : undefined;
  return undefined;
}

/** Presence is significant, even when malformed. Never fall back to a legacy allow/deny card. */
export function hasApprovalCardMarker({ interrupt }: { interrupt: Interrupt }, _optional: Empty = {}): boolean {
  const meta = interrupt.metadata;
  return typeof meta === 'object' && meta !== null && Object.hasOwn(meta, 'approvalCard');
}

export function readApprovalCardInterrupt({ interrupts }: { interrupts: readonly Interrupt[] }, _optional: Empty = {}):
  ApprovalCardRequest | null | undefined {
  const interrupt = interrupts.find(entry => hasApprovalCardMarker({ interrupt: entry }));
  if (!interrupt) return undefined;
  if (interrupts.length !== 1 || interrupt.reason !== 'confirmation') return null;
  const card = readApprovalCardRequest({ value: (interrupt.metadata as { approvalCard: unknown }).approvalCard });
  return card && card.id === interrupt.id ? card : null;
}
