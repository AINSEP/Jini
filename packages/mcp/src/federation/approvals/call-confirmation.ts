import { approvalArgumentKind, approvalArgumentLabel, readAssistantApprovalCopy, redactApprovalInput } from "@jini-ai/core";
import type { FederationMessages } from "../messages.js";
import type { FederatedCallConfirmationOutcome, FederatedCallConfirmationRequest } from "../ports.js";
import type {
  FederatedCallConfirmerOptions, FederatedCallConfirmerRequired,
  FederatedCardOffers, FederatedConfirmationContext, FederatedConfirmationSpec, FederatedConfirmCallInput,
} from "./ports.js";
import { isFoldableText, VERY_LARGE_LENGTH } from "./argument-code.js";
import { approvalContext, cardOffers, isRemembered, rememberApproval } from "./remembered-approval.js";

// The label is for reading; `name` keeps the raw argument path, which decides whether text is code.
function argumentDetail(name: string, value: unknown, label: string): FederatedConfirmationSpec["details"][number] {
  if (typeof value === "string") {
    return isFoldableText({ name, value }) ? { label, value, format: "code" } : { label, value };
  }
  if (value === null || typeof value === "number" || typeof value === "boolean") return { label, value: String(value) };
  return { label, value: JSON.stringify(value, null, 2) ?? String(value), format: "code" };
}

type ArgumentRow = FederatedConfirmationSpec["details"][number];

type ArgumentPath = readonly (string | number)[];

function children(path: ArgumentPath, value: object) {
  return Object.entries(value).map(([key, item]) => ({ path: [...path, Array.isArray(value) ? Number(key) : key], item }));
}

type PathLabel = (path: ArgumentPath) => string;

function pathDetail(path: ArgumentPath, value: unknown, label: PathLabel): ArgumentRow {
  return argumentDetail(path.join("."), value, label(path));
}

function siblingRows(path: ArgumentPath, value: unknown, label: PathLabel): ArgumentRow[] {
  // Structured code rows are collapsed by the card renderer. Open each sibling's values.
  if (value === null || typeof value !== "object") return [pathDetail(path, value, label)];
  const entries = children(path, value);
  if (!entries.length) return [pathDetail(path, value, label)];
  return entries.flatMap(child => siblingRows(child.path, child.item, label));
}

function holdsText(value: unknown): boolean {
  if (typeof value === "string") return true;
  return value !== null && typeof value === "object" && Object.values(value).some(holdsText);
}

// A structured value folds as one JSON block, which would hide any prose inside it.
function valueRows(path: ArgumentPath, value: unknown, label: PathLabel): ArgumentRow[] {
  const open = typeof value !== "string" && holdsText(value) && JSON.stringify(value).length <= VERY_LARGE_LENGTH;
  return open ? siblingRows(path, value, label) : [pathDetail(path, value, label)];
}

// Expand groups containing routing or message fields and keep their other arguments visible.
function messageRows(path: ArgumentPath, value: unknown, label: PathLabel): ArgumentRow[] | undefined {
  if (value === null || typeof value !== "object") {
    return approvalArgumentKind({ path: path.join(".") }) ? [{ label: label(path), value: String(value) }] : undefined;
  }
  const entries = children(path, value).map(child => ({ ...child, open: messageRows(child.path, child.item, label) }));
  if (!entries.some(({ open }) => open)) return undefined;
  return entries.flatMap(child => child.open ?? siblingRows(child.path, child.item, label));
}

/** The title the input schema gives the argument at `path`. It comes from the connected server, so it
 * is cleaned and bounded like any other outside title. @complexity O(depth). */
function schemaTitle(schema: unknown, path: ArgumentPath): string | undefined {
  let field = schema;
  for (const key of path) {
    const properties = (field as { properties?: Record<string, unknown> } | null | undefined)?.properties;
    field = properties && Object.hasOwn(properties, key) ? properties[key] : undefined;
  }
  return readAssistantApprovalCopy({ value: { title: (field as { title?: unknown } | null | undefined)?.title } })?.title;
}

function argumentDetails(request: FederatedCallConfirmationRequest, messages: FederationMessages) {
  // The opaque references stay in the call. The card substitutes the names bound to the approval.
  const args = request.attachmentNames ? { ...request.arguments, jiniAttachmentIds: request.attachmentNames } : request.arguments;
  const shown = redactApprovalInput({ value: args, locale: "en" }) as Record<string, unknown>;
  const label: PathLabel = (path) => approvalArgumentLabel({ segments: path }, { title: schemaTitle(request.inputSchema, path) });
  const rows = Object.entries(shown).flatMap(([name, value]) => {
    // The checked files must be visible before confirmation, including on collapsed cards.
    if (name === 'jiniAttachmentIds' && request.attachmentNames) return siblingRows([name], value, label);
    return messageRows([name], value, label) ?? valueRows([name], value, label);
  });
  const disclosure = { label: messages.argumentsLabel, details: [{ label: messages.argumentsLabel, value: shown }] };
  return { rows, disclosure };
}

function confirmationAlternatives({ request, messages, offers }: {
  request: FederatedCallConfirmationRequest;
  messages: FederationMessages;
  offers: FederatedCardOffers;
}): NonNullable<FederatedConfirmationSpec["alternatives"]> {
  const alternatives: NonNullable<FederatedConfirmationSpec["alternatives"]>[number][] = [];
  // Permanent deletion always needs this call's explicit answer, even if a host asks for scopes.
  // Payments and unreadable actions also need a fresh answer.
  if (!request.destructive && !request.requiresFreshApproval && request.writeShapedInputs.length === 0) {
    if (offers.offerChat) alternatives.push({ id: "allow-chat", label: messages.allowChatLabel, choice: "chat" });
    if (offers.offerAlways) alternatives.push({ id: "allow-always", label: messages.allowAlwaysLabel, choice: "always" });
  }
  return alternatives;
}

/** Pure card data. The host supplies branding; the caller supplies already frozen call arguments. */
export function buildFederatedCallConfirmSpec(
  { request, messages, errorCode }: { request: FederatedCallConfirmationRequest; messages: FederationMessages; errorCode: string },
  { offers = { offerChat: false, offerAlways: false } }: { offers?: FederatedCardOffers } = {},
): FederatedConfirmationSpec {
  const { rows: argumentRows, disclosure } = argumentDetails(request, messages);
  const alternatives = confirmationAlternatives({ request, messages, offers });
  return {
    toolId: request.toolId, errorCode, title: messages.confirmationTitle({ request }),
    description: messages.confirmationDescription,
    details: [{ label: messages.serviceLabel, value: request.connectionLabel }, { label: messages.toolLabel, value: request.remoteName },
      ...(argumentRows.length ? argumentRows : [{ label: messages.argumentsLabel, value: messages.noArguments }])],
    ...(argumentRows.length ? { detailDisclosure: disclosure } : {}),
    warning: messages.confirmationWarning({ request }),
    danger: request.destructive, confirmLabel: messages.confirmLabel, ...(alternatives.length ? { alternatives } : {}),
  };
}

/** Remembered-approval orchestration over host-owned storage, presentation and permission ports.
 * The host adapts the returned object-argument function to its federation runtime callback.
 * Lookup failures fail closed. Save failures allow the approved call and are reported via a port.
 * A destructive or write-shaped call always asks again: neither remembered scope can skip its
 * card and no remember button is offered. The card and lookups are one mechanism for every
 * external server, agent plugin and integration; no per-plugin consent setting is read.
 * A stale always grant is removed so the operator's list stops claiming it is still valid.
 * Frozen arguments shown on the card are the arguments that run; a remembered grant changes
 * only whether a card is required, never what is sent. One explicit answer authorizes one call.
 */
export function createFederatedCallConfirmer<Context extends FederatedConfirmationContext, Exchanges>(
  required: FederatedCallConfirmerRequired<Context, Exchanges>, options: FederatedCallConfirmerOptions = {},
): (required: FederatedConfirmCallInput<Context>) => Promise<FederatedCallConfirmationOutcome> {
  return async ({ context, request }) => {
    // A fresh decision never consults stored grants and never offers to save this approval.
    const approvals = request.requiresFreshApproval ? undefined : options.approvals;
    const keys = approvalContext({ context, request, approvals, fingerprintDomain: required.fingerprintDomain });
    if (approvals && await isRemembered({ approvals, request, keys }, options)) return { confirmed: true };
    const offers = await cardOffers({ request, principalId: context.principal.id, keys, approvals, options });
    const spec = buildFederatedCallConfirmSpec({ request, messages: required.messages, errorCode: required.errorCode }, { offers });
    const outcome = await required.humanConfirm.ask({ context, surfaceExchanges: required.surfaceExchanges, spec });
    if (!outcome.confirmed) return outcome;
    // Never trust a remember scope the host did not offer, even with a valid one-call answer.
    const choice = spec.alternatives?.find(alternative => alternative.choice === outcome.choice)?.choice;
    if (approvals && choice) await rememberApproval({ context, request, keys, approvals, choice, options });
    return { confirmed: true };
  };
}
