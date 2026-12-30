/** Approval policy for one tool call. Authorization is checked independently. */
import { TRASH_BIN_NAMES } from "./trash-bin-names.js";

export const APPROVAL_CARD_SWITCHES = [
  { key: "deletion", label: "Delete", defaultValue: true },
  { key: "spending", label: "Pay, buy or move money", defaultValue: true },
  { key: "outbound", label: "Send or post to other people", defaultValue: true },
  { key: "access", label: "Change who has access", defaultValue: true },
  { key: "toolChanges", label: "Other plugin and connected-tool changes", defaultValue: false },
  { key: "browserActions", label: "Other browser actions", defaultValue: false },
] as const;

export type ApprovalCardCategory = typeof APPROVAL_CARD_SWITCHES[number]["key"];
export type ApprovalCardsSettings = Readonly<Record<ApprovalCardCategory, boolean>>;
export const DEFAULT_APPROVAL_CARDS: ApprovalCardsSettings = Object.freeze(Object.fromEntries(
  APPROVAL_CARD_SWITCHES.map(({ key, defaultValue }) => [key, defaultValue]),
) as ApprovalCardsSettings);

const DESTRUCTIVE = "confirm-destructive";
type Confirmation = "none" | "confirm" | typeof DESTRUCTIVE;
type Reason = ApprovalCardCategory | "unknown";
type Card = {
  readonly confirmation: Exclude<Confirmation, "none">;
  readonly reason: Reason;
  /** This call also deletes, so the delete switch covers it when `reason`'s switch is off. */
  readonly alsoDeletes?: boolean;
};
type Decision = { readonly confirmation: "none"; readonly reason: null } | Card;

type Effect = "read" | "write" | "destructive" | "spends-money" | "unknown";
interface Call {
  readonly toolName: string;
  readonly args: unknown;
  readonly annotations?: { readonly readOnlyHint?: boolean | undefined; readonly destructiveHint?: boolean | undefined } | undefined;
  readonly effect?: Effect | undefined;
  readonly settings?: ApprovalCardsSettings | undefined;
  /** Host-verified free media generation skips the name-based payment heuristic. */
  readonly freeMediaGeneration?: boolean | undefined;
  /** The host verified that this exact call buys nothing (a price check), so no payment card. Delete,
   * send and access cards are unaffected. */
  readonly knownFree?: boolean | undefined;
  /** The tool belongs to a connected server, so a name matching the chat pane's own send is not it. */
  readonly connectedTool?: boolean | undefined;
  /** Keep an unknown-effect card only when this call path previously required one. */
  readonly priorUnknownApproval?: "all" | "executor-depth" | undefined;
  /** Browser adapters may supply a summary or a previously observed label for the action target. */
  readonly browser?: { readonly actionHints?: readonly string[] | undefined } | undefined;
}

type Risk = Decision & {
  /** Spending and unreadable inputs may require a fresh approval even when another reason wins. */
  readonly spends: boolean;
  readonly unreadable: boolean;
  /** Protected actions named in a generic executor's input. */
  readonly actions: readonly string[];
};

const direct = { confirmation: "none", reason: null } as const;
const removal = { confirmation: DESTRUCTIVE, reason: "deletion" } as const;
const card = (reason: Reason): Card => ({ confirmation: "confirm", reason });

const words = (list: string): ReadonlySet<string> => new Set(list.split(" "));
const READ = words("get list read search describe find fetch lookup show view check count inspect preview estimate quote report");
const ORDINARY_WRITE = words("add append cancel clear copy create edit export format generate import move rename render reorder save set sync update upsert");
const SPEND = words("pay payment payout charge buy purchase checkout refund transfer subscribe upgrade donate bid rent withdraw trade swap");
const GENERATED_MEDIA = words("image images video videos audio voice music speech sound");
/** `generate_*` media always counts. These verbs also make free containers, so what follows decides. */
const MEDIA_VERBS = words("create make");
const CONVERSION_SOURCES = words("text image");
const CONVERSION_TARGETS: ReadonlySet<string> = new Set([...GENERATED_MEDIA, "3d"]);
/** `add_text_to_image` places something on an existing item rather than generating a new one. */
const PLACEMENT = words("add append apply archive assign attach burn cancel clear copy delete drag draw drop edit embed export import insert link map move overlay paste purge remove rename restore save send set share update upload upsert write");
/** Words that may follow the media noun while the name still asks for generation. A canvas, project,
 * folder or playlist is not one of them: making those costs nothing. */
const GENERATION_TAIL = words("variation variations variant variants clip clips generation task job request prediction batch async sync stream edit hd");
const GENERATION_SOURCE = words("from with using by for via");
/** `text_to_speech_voices` and the like only report on the service. */
const REPORTING = words("status history models voices settings options");
const NON_ACTION_NOUN_PREFIX = words("add archive cancel clear copy delete drop edit export format generate import move purge remove rename render restore save tombstone truncate unpublish update upsert");
const NON_FINANCIAL_TARGETS: Readonly<Record<string, ReadonlySet<string>>> = {
  checkout: words("branch commit repo repository ref"),
  transfer: words("asset assets file files ownership"),
};
const MONEY_TARGETS = words("money funds cash");
/** Verbs that pay only when money follows them: `wire_component` and `send_message` cost nothing. */
const MONEY_VERBS = words("send wire");
const SEND = words("tweet retweet send resend deliver reply forward broadcast invite share submit");
const OUTBOUND_VERBS_OR_OBJECTS = words("comment message email dm");
const OUTBOUND_OBJECT_QUALIFIERS = words("address addresses field template templates preview body subject text id history status settings log");
/** `order` is a verb only when it leads the name or follows one of these (`get_order`, `update_order`). */
const ORDERING = words("place submit create confirm make");
/** Verbs that change the person's own copy of a comment or message, so nothing reaches anyone else. */
const OWN_ITEM = words("approve unapprove moderate reject resolve hide unhide spam trash restore pin unpin flag unflag label labels tag untag star unstar mark read unread draft archive unarchive mute snooze");
/** On a held email or message these can release or answer it. On a comment they only moderate it. */
const RELEASING = words("approve unapprove reject resolve moderate");
const CONNECTORS = words("to from as the a an");
/** Saving a reply or forward as a draft sends nothing. */
const DRAFTABLE = words("reply forward");
/** Publishing these can be undone by unpublishing. A bare `post` is not one: it may be a social post. */
const SITE_ITEMS = words("page pages entry entries content collection collections theme menu");
const SITE_PUBLISH_WORDS = words("publish admin cms site draft record post posts the a");
const CONTENT_POST_NEIGHBORS = words("admin cms site publish delete by id draft status");
/** The chat pane's own send: it hands text to the assistant, not to a person. */
const OWN_CHAT_SEND = "chat.send_message";
const RENEWALS = words("renew renewal renewals autorenew autorenewal autorenewals");
const RENEWAL_QUALIFIERS = words("the a an auto automatic trial trials s subscription plan domain");
/** What may follow the renewal word while it is still the renewal that is cancelled. A reminder or
 * notice about a renewal is a thing of its own. */
const RENEWAL_TAIL: ReadonlySet<string> = new Set([...RENEWAL_QUALIFIERS, "for", "of", "on", "id"]);
/** A read verb does not excuse a name that also does something else (`get_and_send`). */
const CONJUNCTION = words("and or then");
const EXECUTOR = words("execute run invoke call dispatch perform use proxy");
const ACTION_KEYS = words("tool tool_name toolName tool_slug toolSlug action name method operation function function_name command");
/** More places an executor names an action. These, and names inside JSON text, only ever add a
 * delete or payment card: they are never a reason to ask about posting, access or other changes. */
const FURTHER_ACTION_KEYS = words("tool_id toolId action_name actionName httpMethod http_method");
const METHOD_KEYS = words("method httpMethod http_method");
/** Fields through which a tool that is not an executor says what it is about to do
 * (`table_operation {operation:'delete'}`). Free-text fields such as `name` or `title` are not here. */
const ARGUMENT_ACTION_KEYS = words("operation operations action actions op command action_name actionName method httpMethod http_method");
/** The longest argument string read as nested JSON. */
const MAX_JSON_CHARS = 64 * 1024;
/** As a `method`, these say how a request travels, not what it does. `DELETE` still counts. */
const TRANSPORT_METHOD = /^(get|head|options|post|put|patch)$/i;
/** Free text (a title, a person's name) is not an action name. */
const ACTION_VALUE = /^[\w.:/-]{1,128}$/;
const MAX_DEPTH = 6;

const SYSTEM_PROMPT_ACTION = /(?:set|update|edit|change).*(?:system_prompt|system_instruction)/;
const ASSISTANT_PREFIX = /^(?:assistant|agent)_/;
const READ_ACTION = /^(?:get|list|read|search|describe)_/;
const ASSISTANT_ACCESS_ACTION = /(?:assistant|agent).*(?:instruction|privacy|permission|access|policy)/;
const ACCESS_VERBS = words("grant allow authorize give revoke set update edit change add remove assign reset rotate connect disconnect link unlink transfer share");
const ACCESS_OBJECTS = words("access permission permissions role roles credentials password account ownership");
const SIGN_IN = words("signin signout login logout");
const SQL_ACTION = /(?:execute_sql|apply_migration|run_query|query_database)/;
const REVERSIBLE_REMOVAL_ACTION = /(?:^|_)(?:trash|archive|tombstone|unpublish)(?:_|$)/;
const DELETE = words("delete purge drop destroy truncate remove revoke erase wipe cancel rm");
const BIN_NAMES: ReadonlySet<string> = new Set(TRASH_BIN_NAMES);
const BIN_IN_NAME = new RegExp(`(?:^|_)(?:${TRASH_BIN_NAMES.join("|")})(?:_|$)`);
const BIN_QUALIFIERS = words("the recycle");
const BIN_REVERSALS = words("undo restore recover");
/** As an argument value, these delete nothing: a cancelled record stays, and the others only take
 * access away. Tool names and executor actions that say the same keep their cards. */
const KEEPS_RECORD_ACTIONS = words("cancel remove_permission remove_permissions revoke_permission revoke_permissions remove_access revoke_access");

function nameParts(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])(?=[A-Z][a-z])/g, "$1 ")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function movesMoneyAt(parts: readonly string[], index: number): boolean {
  return MONEY_VERBS.has(parts[index]!) && MONEY_TARGETS.has(parts[index + 1]!) && !NON_ACTION_NOUN_PREFIX.has(parts[index - 1]!);
}

function spendsAt(parts: readonly string[], index: number): boolean {
  // Sending or wiring money is a payment; sending a message only uses the delivery rule.
  if (movesMoneyAt(parts, index)) return true;
  // An order can also be the object of a lookup or edit.
  const preceding = parts[index - 1]!;
  // Browser summaries may use a determiner in "place an order".
  if (parts[index] === "order") {
    const verb = ["a", "an", "the"].includes(preceding) ? parts[index - 2]! : preceding;
    return index === 0 || ORDERING.has(verb);
  }
  // A charge or refund can be an existing record being edited or deleted.
  const verb = parts[index]!;
  return SPEND.has(verb) && !NON_ACTION_NOUN_PREFIX.has(preceding) && !NON_FINANCIAL_TARGETS[verb]?.has(parts[index + 1]!);
}

function generatesMediaAt(parts: readonly string[], index: number): boolean {
  // Only media generation is a paid action by name; report generation is an ordinary call.
  if (parts[index] !== "generate" || NON_ACTION_NOUN_PREFIX.has(parts[index - 1]!)) return false;
  const noun = parts[index + 1]!;
  // "media" also qualifies free things (`generate_media_sitemap`), so only a generation may follow it.
  // It is deliberately absent from GENERATED_MEDIA: `create_media` usually files a library entry.
  return GENERATED_MEDIA.has(noun) || (noun === "media" && isGenerationTail(noun, parts.slice(index + 2)));
}

function reports(part: string): boolean {
  return READ.has(part) || REPORTING.has(part);
}

function isGenerationTail(noun: string, tail: readonly string[]): boolean {
  for (const [index, part] of tail.entries()) {
    // After "from" or "with" the words describe the input, unless they ask about the job.
    if (GENERATION_SOURCE.has(part)) return !tail.slice(index + 1).some(reports);
    const soundEffect = noun === "sound" && (part === "effect" || part === "effects");
    if (!soundEffect && !GENERATION_TAIL.has(part) && !/^v?\d+$/.test(part)) return false;
  }
  return true;
}

/** `create_video` and `make_image` are the same paid operation as `generate_video`. */
function makesMediaAt(parts: readonly string[], index: number): boolean {
  const noun = parts[index + 1]!;
  return MEDIA_VERBS.has(parts[index]!) && GENERATED_MEDIA.has(noun) && !NON_ACTION_NOUN_PREFIX.has(parts[index - 1]!) &&
    isGenerationTail(noun, parts.slice(index + 2));
}

/** `text_to_video`, `image_to_video`: the conversion itself names the generation. */
function convertsMediaAt(parts: readonly string[], index: number): boolean {
  const target = parts[index + 2]!;
  return CONVERSION_SOURCES.has(parts[index]!) && parts[index + 1] === "to" && CONVERSION_TARGETS.has(target) &&
    !PLACEMENT.has(parts[index - 1]!) && isGenerationTail(target, parts.slice(index + 3));
}

function paidMediaAt(parts: readonly string[], index: number): boolean {
  return generatesMediaAt(parts, index) || makesMediaAt(parts, index) || convertsMediaAt(parts, index);
}

/** Turning a renewal off keeps everything that exists, so it is not a delete. */
function cancelsRenewalAt(parts: readonly string[], index: number): boolean {
  if (parts[index] !== "cancel") return false;
  let next = index + 1;
  while (RENEWAL_QUALIFIERS.has(parts[next]!)) next += 1;
  return RENEWALS.has(parts[next]!) && parts.slice(next + 1).every(part => RENEWAL_TAIL.has(part));
}

function deletesAt(parts: readonly string[], index: number): boolean {
  return DELETE.has(parts[index]!) && !cancelsRenewalAt(parts, index);
}

/** "Move to Trash" is how many screens word their delete button. Restoring or opening the bin is not. */
function binsAt(parts: readonly string[], index: number): boolean {
  if (parts[index] !== "move" || BIN_REVERSALS.has(parts[index - 1]!)) return false;
  return parts.some((part, to) => {
    if (to <= index || part !== "to") return false;
    let destination = to + 1;
    while (BIN_QUALIFIERS.has(parts[destination]!)) destination += 1;
    return BIN_NAMES.has(parts[destination]!);
  });
}

function publishesSiteContent(parts: readonly string[]): boolean {
  return parts.some(part => SITE_ITEMS.has(part)) && parts.every((part, index) =>
    // Plural posts are only the site's own after "content": `publish_page_posts` is a social page.
    part === "posts" ? parts[index - 1] === "content" : SITE_ITEMS.has(part) || SITE_PUBLISH_WORDS.has(part));
}

function ownContentWord(part: string | undefined): boolean {
  return part === undefined || READ.has(part) || ORDINARY_WRITE.has(part) || CONTENT_POST_NEIGHBORS.has(part);
}

/** `content_post_get` names a kind of page, where `post` sends nothing anywhere. A channel beside it
 * (`social_content_post`, `content_post_twitter`) makes it a post to other people. */
function namesContentPost(parts: readonly string[], index: number): boolean {
  return parts[index - 1] === "content" && ownContentWord(parts[index - 2]) && ownContentWord(parts[index + 1]);
}

function postsAt(parts: readonly string[], index: number): boolean {
  const part = parts[index];
  if (part === "publish") return !publishesSiteContent(parts);
  if (namesContentPost(parts, index)) return false;
  // In update_post, post names the object being edited. A compound action can still send.
  return part === "post" && !parts.includes("draft") && !NON_ACTION_NOUN_PREFIX.has(parts[index - 1]!);
}

/** A name whose read verb comes before any acting word: `get_post`, `get_transfer_status`. */
function hasAction(parts: readonly string[], action: (parts: readonly string[], index: number) => boolean): boolean {
  const index = parts.findIndex((_, index) => action(parts, index));
  if (index === -1) return false;
  // Compound commands can perform an action after a read.
  return !parts.slice(0, index).some(part => READ.has(part)) || parts.some(part => CONJUNCTION.has(part));
}

function legacyNameDecision(parts: readonly string[], args: unknown, destructive: boolean): Decision | undefined {
  const name = parts.join("_");
  // These report as `access`, and keep the delete switch's cover when they also delete.
  const access = (): Card => ({ ...card("access"),
    alsoDeletes: storageDecision(name, parts, args, destructive)?.confirmation === DESTRUCTIVE });
  // Protected instruction changes keep precedence over read-looking names.
  if (SYSTEM_PROMPT_ACTION.test(name)) return access();
  if (READ_ACTION.test(name.replace(ASSISTANT_PREFIX, "")) && !destructive && !parts.some(part => CONJUNCTION.has(part))) return direct;
  if (ASSISTANT_ACCESS_ACTION.test(name)) return access();
  return storageDecision(name, parts, args, destructive);
}

function storageDecision(name: string, parts: readonly string[], args: unknown, destructive: boolean): Decision | undefined {
  // Keep the existing statement-level deletion decision for SQL and reversible removals.
  if (SQL_ACTION.test(name)) return sqlCallDeletesData(args, destructive) ? removal : direct;
  if (destroysStoredItems(parts)) return removal;
  // Asked for by name, moving to the bin is a delete even though `trash_*` tools stay direct.
  if (hasAction(parts, binsAt)) return removal;
  if (REVERSIBLE_REMOVAL_ACTION.test(name)) return direct;
  if (hasAction(parts, deletesAt) || destructive) return removal;
  return undefined;
}

/** Emptying a bin ends the reversible state, and unlinking a file removes it. */
function destroysStoredItems(parts: readonly string[]): boolean {
  if (READ.has(parts[0]!)) return false;
  return parts.some((part, index) => (part === "empty" && BIN_IN_NAME.test(parts.slice(index + 1).join("_")))
    || (part === "unlink" && ["file", "files"].includes(parts[index + 1]!)));
}

/** The card of a name that changes access, given what its other words already decided. */
function accessDecision(base: Decision | undefined): Card {
  // A revocation keeps the stronger warning and belongs to the access switch.
  // It reports as `access`, and the delete switch covers it when the access switch is off.
  if (base?.confirmation === DESTRUCTIVE) return { ...base, reason: "access", alsoDeletes: true };
  return { ...card("access"), alsoDeletes: base !== undefined && base.confirmation !== "none" && base.alsoDeletes === true };
}

function nameDecisions(parts: readonly string[], args: unknown, destructive: boolean, freeMediaGeneration: boolean | undefined): Decision[] {
  const base = legacyNameDecision(parts, args, destructive);
  const decisions: Decision[] = [];
  if (hasAction(parts, spendsAt) || (!freeMediaGeneration && hasAction(parts, paidMediaAt))) decisions.push(card("spending"));
  const action = hasAction(parts, accessAt) ? accessDecision(base) : base;
  if (action && action.confirmation !== "none") decisions.push(action);
  if (sendsToOthers(parts, args)) decisions.push(card("outbound"));
  return decisions;
}

function accessAt(parts: readonly string[], index: number): boolean {
  const verb = parts[index]!;
  if (SIGN_IN.has(verb) || verb === "unshare") return true;
  // Sign in and log out have both one-word and two-word spellings.
  if (verb === "sign" || verb === "log") return ["in", "out"].includes(parts[index + 1]!);
  // "Modify" only signals an access change when it directly names the access being edited.
  if (verb === "modify") return ["access", "permission", "permissions", "role", "roles"].includes(parts[index + 1]!);
  if (!ACCESS_VERBS.has(verb)) return false;
  const target = parts.slice(index + 1);
  return target.some(part => ACCESS_OBJECTS.has(part)) || /(?:^|_)(?:api_key|protected_settings)(?:_|$)/.test(target.join("_"));
}
/** In `post_draft_reply` the leading "post" is the action and the draft is what gets posted. */
function postsADraft(parts: readonly string[]): boolean {
  const post = parts.indexOf("post");
  return post !== -1 && post < parts.indexOf("draft") && parts[post - 1] !== "content";
}

/** `mark_message_read`, `approve_comment`, `message_star`: the message or comment is only the object. */
function actsOnOwnItemAt(parts: readonly string[], index: number): boolean {
  // `label_and_email` and `post_comment_draft` still send.
  if (parts.some(part => CONJUNCTION.has(part)) || postsADraft(parts)) return false;
  if (parts[index] !== "comment" && parts.some(part => RELEASING.has(part))) return false;
  let before = index - 1;
  while (CONNECTORS.has(parts[before]!)) before -= 1;
  // After the noun only a final word counts: `email_unread_summary` may well send one.
  return OWN_ITEM.has(parts[before]!) || (index === parts.length - 2 && OWN_ITEM.has(parts[index + 1]!));
}

/** A send verb that here saves a draft, or names a migration's direction. */
function deliversNothingAt(parts: readonly string[], index: number): boolean {
  const part = parts[index]!;
  if (part === "forward" && parts[index - 1] === "migrate") return true;
  return DRAFTABLE.has(part) && (parts[index - 1] === "draft" || parts[index + 1] === "draft") && !postsADraft(parts);
}

function outwardAt(parts: readonly string[], index: number): boolean {
  const part = parts[index]!;
  const preceding = parts[index - 1]!;
  // An edit or deletion of an outbound item does not perform its original delivery.
  if (NON_ACTION_NOUN_PREFIX.has(preceding)) return false;
  // A broadcast can be a draft until a delivery action is named.
  if (part === "broadcast" && preceding === "create") return false;
  // A message or email being edited is the object of the change, not a send.
  if (OUTBOUND_VERBS_OR_OBJECTS.has(part)) {
    return !ORDINARY_WRITE.has(preceding) && !OUTBOUND_OBJECT_QUALIFIERS.has(parts[index + 1]!) && !actsOnOwnItemAt(parts, index);
  }
  return (SEND.has(part) && !movesMoneyAt(parts, index) && !deliversNothingAt(parts, index)) || postsAt(parts, index);
}

function isOutboundItemLookup(parts: readonly string[], args: unknown): boolean {
  if (parts.length !== 1 || !OUTBOUND_VERBS_OR_OBJECTS.has(parts[0]!)) return false;
  if (args === null || typeof args !== "object") return false;
  const fields = Object.keys(args);
  // The sole ID of an existing message, email or comment identifies a lookup, not a recipient.
  return fields.length === 1 && nameParts(fields[0]!).join("_") === `${parts[0]}_id`;
}

function sendsToOthers(parts: readonly string[], args: unknown): boolean {
  return hasAction(parts, outwardAt) && !isOutboundItemLookup(parts, args);
}

function namesAction(key: string, value: unknown): value is string {
  if (typeof value !== "string" || !(ACTION_KEYS.has(key) || FURTHER_ACTION_KEYS.has(key)) || !ACTION_VALUE.test(value)) return false;
  // A transport method does not identify the action. DELETE remains meaningful.
  return !METHOD_KEYS.has(key) || !TRANSPORT_METHOD.test(value);
}

/** Some executors pass the called tool's input as JSON text. Anything else stays a string. */
function nestedJson(value: unknown): unknown {
  if (typeof value !== "string" || value.length > MAX_JSON_CHARS || !/^\s*[[{]/.test(value)) return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

type NamedAction = { readonly name: string; readonly further: boolean };

/** The action names a generic executor's arguments carry, nested batches included. `further` marks
 * a name found under a further key or inside JSON text. `unreadable` is set when the input itself
 * goes past the depth cap, where an action could hide.
 * @complexity O(n) in the argument tree's size, depth-capped. */
function inspectArguments(args: unknown, executor: boolean): { named: NamedAction[]; unreadable: boolean } {
  const named: NamedAction[] = [];
  let unreadable = false;
  const visit = (key: string, child: unknown, depth: number, inJson: boolean): void => {
    if (!executor) return walk(child, depth, inJson);
    if (namesAction(key, child)) {
      named.push({ name: child, further: inJson || FURTHER_ACTION_KEYS.has(key) });
      return;
    }
    const parsed = nestedJson(child);
    walk(parsed, depth, inJson || parsed !== child);
  };
  const walk = (value: unknown, depth: number, inJson: boolean): void => {
    if (value === null || typeof value !== "object") return;
    // Beyond this depth the call could contain an action that was not inspected.
    if (depth > MAX_DEPTH) { unreadable ||= !inJson; return; }
    for (const [key, child] of Object.entries(value)) visit(key, child, depth + 1, inJson);
  };
  walk(args, 0, false);
  return { named, unreadable };
}

/** Whether the string under `key` says what a non-executor's call does. */
function namesArgumentAction(key: string, value: string): boolean {
  if (!ARGUMENT_ACTION_KEYS.has(key) || !ACTION_VALUE.test(value)) return false;
  // As a `method`, only DELETE says what the call does.
  return !METHOD_KEYS.has(key) || /^delete$/i.test(value);
}

/** Action-like argument values of a call, batches included.
 * @complexity O(n) in the argument tree's size, depth-capped. */
function argumentActions(args: unknown): string[] {
  const found: string[] = [];
  const walk = (value: unknown, key: string, depth: number): void => {
    if (typeof value === "string") {
      if (namesArgumentAction(key, value)) found.push(value);
      return;
    }
    if (value !== null && typeof value === "object" && depth <= MAX_DEPTH) {
      // A list's entries keep the list's key: `{ actions: ["delete"] }`.
      for (const [childKey, child] of Object.entries(value)) walk(child, Array.isArray(value) ? key : childKey, depth + 1);
    }
  };
  walk(args, "", 0);
  return found;
}

/** The bare audit event kind filters the log. Keep other action arguments available to classify. */
function withoutAuditEventFilter(call: Call, name: string): unknown {
  const { args } = call;
  if (call.effect !== undefined || call.annotations?.readOnlyHint !== true || !/^(?:update_)?audit_log$/.test(name)) return args;
  if (args === null || typeof args !== "object" || Array.isArray(args)) return args;
  const { action, ...rest } = args as Record<string, unknown>;
  return action === "delete" ? rest : args;
}

/** The delete and payment cards a non-executor's arguments name. Never any other kind of card, and
 * none for a read, where `action: "delete"` is a search filter. */
function argumentDecisions(call: Call, parts: readonly string[]): Decision[] {
  const name = parts.join("_");
  // SQL keeps its statement-level policy, including how it treats additional string parameters.
  if (call.annotations?.readOnlyHint === true && SQL_ACTION.test(name)) return [];
  // On the table dispatcher, operation names the action. The remote's generic hint cannot
  // override it. An independently verified read remains a read.
  if (isReadCall(call, parts, false)) return [];
  return argumentActions(withoutAuditEventFilter(call, name)).map(nameParts)
    .filter(action => !KEEPS_RECORD_ACTIONS.has(action.join("_")))
    .flatMap(action => nameDecisions(action, {}, false, call.freeMediaGeneration).flatMap(protectedArgumentDecision));
}

function effectDecision(effect: Effect | undefined): Decision | undefined {
  if (effect === "destructive") return removal;
  if (effect === "spends-money") return card("spending");
  // An explicitly undeclared effect is stronger evidence of ambiguity than the tool's name.
  if (effect === "unknown") return card("unknown");
  return undefined;
}

function strongestDecision(required: Decision, candidate: Decision): Decision {
  if (candidate.confirmation === DESTRUCTIVE || required.confirmation === "none") return candidate;
  // Report a specific action when a generic fallback also calls for the same card.
  if (required.reason === "unknown" && candidate.reason !== null) return candidate;
  return required;
}

function documentedEffect(call: Call, parts: readonly string[]): boolean {
  return call.effect !== undefined || typeof call.annotations?.readOnlyHint === "boolean" ||
    typeof call.annotations?.destructiveHint === "boolean" ||
    parts.some(part => READ.has(part) || ORDINARY_WRITE.has(part));
}

function isOrdinary(parts: readonly string[], args: unknown): boolean {
  return parts.some(part => READ.has(part) || ORDINARY_WRITE.has(part)) ||
    legacyNameDecision(parts, args, false)?.confirmation === "none";
}

function namedDecisions(action: string, call: Call): Decision[] {
  const parts = nameParts(action);
  const decisions = nameDecisions(parts, call.args, false, call.freeMediaGeneration);
  // Dispatching a named action is only understood if the name conveys its effect.
  if (decisions.length > 0) return decisions;
  if (parts.some(part => READ.has(part))) return [direct];
  if (isOrdinary(parts, call.args)) return [card("toolChanges")];
  return [unknownDecision(call)];
}

function unknownDecision(call: Call): Decision {
  return call.priorUnknownApproval === "all" ? card("unknown") : direct;
}

function isReadCall(call: Call, parts: readonly string[], allowHint = true): boolean {
  if (call.effect === "read" || parts.some(part => READ.has(part))) return true;
  // The statement distinguishes reads from writes for a generic query executor.
  if (SQL_ACTION.test(parts.join("_"))) return isReadOnlySql(call.args);
  // A remote hint cannot turn an identifiable ordinary write into a read.
  return allowHint && call.annotations?.readOnlyHint === true && !parts.some(part => ORDINARY_WRITE.has(part));
}

function fallbackDecision(call: Call, parts: readonly string[]): Decision {
  if (call.browser) return call.effect === "read" ? direct : card("browserActions");
  // A reviewed read or a normal read verb does not count as an ordinary write.
  if (isReadCall(call, parts)) return direct;
  if (documentedEffect(call, parts) || isOrdinary(parts, call.args)) return card("toolChanges");
  return unknownDecision(call);
}

function isOn(category: ApprovalCardCategory, settings: ApprovalCardsSettings): boolean {
  return settings[category] ?? DEFAULT_APPROVAL_CARDS[category];
}

function activeDecision(decisions: readonly Decision[], settings: ApprovalCardsSettings): Decision {
  let answer: Decision = direct;
  for (const decision of decisions) {
    if (decision.reason === null) continue;
    const { confirmation, reason, alsoDeletes } = decision;
    // Unknown effects are outside the opt-in categories and always need a card.
    const enabled = reason === "unknown" || isOn(reason, settings);
    if (enabled) answer = strongestDecision(answer, { confirmation, reason });
    if (!enabled && alsoDeletes && isOn("deletion", settings)) answer = strongestDecision(answer, removal);
  }
  return answer;
}

function nestedActionDecisions(named: readonly NamedAction[], call: Call) {
  return named.map(({ name, further }) => {
    const decisions = namedDecisions(name, call).filter(decision => stillCharged(decision, call));
    return { action: name, decisions: further ? decisions.flatMap(protectedArgumentDecision) : decisions };
  });
}

function stillCharged({ reason }: Decision, call: Call): boolean {
  return call.knownFree !== true || reason !== "spending";
}

function protectedArgumentDecision(decision: Decision): Decision[] {
  if (decision.reason === "spending") return [decision];
  // A delete of a role or permission is reported as `access` by name; here it is just a delete.
  const deletes = decision.confirmation !== "none" && (decision.confirmation === "confirm-destructive" || decision.alsoDeletes);
  return deletes ? [removal] : [];
}

function callDecisions(call: Call, parts: readonly string[], nested: readonly { decisions: Decision[] }[]): Decision[] {
  const decisions = nameDecisions(parts, call.args, call.annotations?.destructiveHint === true, call.freeMediaGeneration);
  const declared = effectDecision(call.effect);
  if (declared) decisions.push(declared);
  for (const { decisions: actions } of nested) decisions.push(...actions);
  // Browser hints come from summaries or target labels. Unrecognized text is still an ordinary browser action.
  for (const hint of call.browser?.actionHints ?? []) decisions.push(...hintDecisions(nameParts(hint), call));
  const ownChatSend = call.toolName === OWN_CHAT_SEND && call.connectedTool !== true;
  return decisions.filter(decision => stillCharged(decision, call) && (!ownChatSend || decision.reason !== "outbound"));
}

/** A button can be on any site, a social one too, so publishing by label is never only the own site's. */
function hintDecisions(parts: readonly string[], call: Call): Decision[] {
  const decisions = nameDecisions(parts, {}, false, call.freeMediaGeneration);
  if (parts.includes("publish") && publishesSiteContent(parts)) decisions.push(card("outbound"));
  return decisions;
}

function priorDepthApproval(call: Call, executor: boolean): boolean {
  return call.priorUnknownApproval === "all" || (executor && call.priorUnknownApproval === "executor-depth");
}

/**
 * Returns the card strength and reason for a call. A locally declared destructive or monetary
 * effect always needs approval. Remote hints and ordinary declarations never override a protected
 * action in the name or in an executor's arguments.
 * @complexity O(n) in the name and argument sizes, with a bounded argument walk.
 */
export function classifyToolCallApproval(call: Call): Risk {
  const parts = nameParts(call.toolName);
  const executor = !call.browser && parts.some(part => EXECUTOR.has(part));
  const { named, unreadable } = inspectArguments(call.args, executor);
  const nested = nestedActionDecisions(named, call);
  const decisions = callDecisions(call, parts, nested);
  // Only calls without a more specific category use the ordinary-action switches.
  const fallback = decisions.length === 0 ? fallbackDecision(call, parts) : undefined;
  // Added after that choice, so a switched-off delete card does not also drop an opt-in card.
  if (!executor) decisions.push(...argumentDecisions(call, parts).filter(decision => stillCharged(decision, call)));
  if (fallback) decisions.push(fallback);
  // Deep input retains a card only for legacy blanket gates or personal executors.
  if (unreadable && priorDepthApproval(call, executor)) decisions.push(card("unknown"));
  const settings = call.settings ?? DEFAULT_APPROVAL_CARDS;
  const decision = activeDecision(decisions, settings);
  const actions = nested.filter(action => activeDecision(action.decisions, settings).confirmation !== "none").map(item => item.action);
  const spends = decisions.some(candidate => candidate.reason === "spending");
  return { ...decision, spends, unreadable, actions };
}

/** Scan SQL values, including nested batches. Dynamic EXECUTE remains gated because its effect is opaque.
 * With no string value at all there is nothing to classify, so the remote's destructive hint decides.
 * @complexity O(n) in total input characters; O(n) for the collected text. */
/** The values nested in an array or object (to keep scanning); none for any other value. */
function nestedValues(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return value !== null && typeof value === "object" ? Object.values(value) : [];
}

function sqlStatements(args: unknown): string[] {
  const pending: unknown[] = [args];
  const visited = new WeakSet<object>();
  const statements: string[] = [];
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value === "string") {
      statements.push(value);
      continue;
    }
    if (value !== null && typeof value === "object" && !visited.has(value)) {
      // Existing deletion checks inspect every SQL value, including deeply nested batches.
      visited.add(value);
      for (const child of nestedValues(value)) pending.push(child);
    }
  }
  return statements;
}

function sqlCode(statement: string): string {
  return statement.replace(/'(?:(?:'')|[^'])*'|\/\*[\s\S]*?\*\/|--[^\r\n]*/g, " ");
}

function sqlCallDeletesData(args: unknown, declaredDestructive: boolean): boolean {
  const statements = sqlStatements(args);
  if (statements.length === 0) return declaredDestructive;
  return statements.some(statement => /\b(?:drop|truncate|delete|execute)\b/i.test(sqlCode(statement)));
}

function isReadOnlySql(args: unknown): boolean {
  const statements = sqlStatements(args).flatMap(statement => sqlCode(statement).split(";").map(part => part.trim()).filter(Boolean));
  // A leading SELECT alone does not establish a read when the batch contains other statements.
  return statements.length > 0 && statements.every(statement => /^(?:select|show)\b/i.test(statement));
}
