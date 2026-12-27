/**
 * @module personal-tool-risk
 * Which calls to the person's own MCP tools need a card: the ones that spend, post, send or delete.
 * Reads and ordinary writes run. It builds on `federatedCallConfirmationForAction` and adds the
 * spending, posting and sending verbs that policy does not cover, matched as whole name parts.
 */
import { federatedCallConfirmationForAction, strongestFederatedConfirmation, type FederatedCallConfirmation } from "./trust.js";
import type { RemoteToolDescriptorAnnotations } from "./ports.js";

export interface PersonalToolRisk {
  readonly confirmation: FederatedCallConfirmation;
  /** The call moves money. A schedule's earlier approval and a remembered approval never cover it. */
  readonly spends: boolean;
  /** Actions a generic executor's input names that themselves need the card. */
  readonly actions: readonly string[];
  /** A generic executor's input is nested too deeply to read, so no remembered approval covers it. */
  readonly unreadable: boolean;
}

const words = (list: string): ReadonlySet<string> => new Set(list.split(" "));
const READ = words("get list read search describe find fetch lookup show view check count");
const SPEND = words("pay payment payout charge buy purchase checkout refund transfer subscribe upgrade donate bid rent withdraw trade swap");
const PAID_MEDIA = words("image video audio voice music");
const OUTWARD = words("post publish comment share submit tweet retweet send message email dm deliver reply forward broadcast invite");
/** `order` is a verb only when it leads the name or follows one of these (`get_order`, `update_order`). */
const ORDERING = words("place submit create confirm make");
/** A read verb does not excuse a name that also does something else (`get_and_send`). */
const CONJUNCTION = words("and or then");
const EDIT_EXISTING = words("edit update rename");
const EXECUTOR = words("execute run invoke call dispatch perform use proxy");
const ACTION_KEYS = words("tool tool_name toolName tool_slug toolSlug action name method operation function function_name command");
/** As a `method`, these say how a request travels, not what it does. `DELETE` still counts. */
const TRANSPORT_METHOD = /^(get|head|options|post|put|patch)$/i;
/** Free text (a title, a person's name) is not an action name. */
const ACTION_VALUE = /^[\w.:/-]{1,128}$/;
const MAX_DEPTH = 6;

function nameParts(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])(?=[A-Z][a-z])/g, "$1 ")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function ordersAt(parts: readonly string[], index: number): boolean {
  return parts[index] === "order" && (index === 0 || ORDERING.has(parts[index - 1]!));
}

function spendsAt(parts: readonly string[], index: number): boolean {
  // Sending money is a payment; sending a message only uses the delivery rule.
  const sendsMoney = parts[index] === "send" && parts[index + 1] === "money";
  // Only media generation is a paid action by name; report generation is an ordinary call.
  const generatesMedia = parts[index] === "generate" && PAID_MEDIA.has(parts[index + 1]!);
  return SPEND.has(parts[index]!) || ordersAt(parts, index) || sendsMoney || generatesMedia;
}
const actsAt = (parts: readonly string[], index: number): boolean => OUTWARD.has(parts[index]!) || spendsAt(parts, index);

/** A name whose read verb comes before any acting word: `get_post`, `get_transfer_status`. */
function isRead(parts: readonly string[]): boolean {
  const read = parts.findIndex(part => READ.has(part));
  if (read === -1 || parts.some(part => CONJUNCTION.has(part))) return false;
  const act = parts.findIndex((_, index) => actsAt(parts, index));
  return act === -1 || read < act;
}

function sendsOutward(parts: readonly string[]): boolean {
  const action = parts.findIndex(part => OUTWARD.has(part));
  // In update_post, post names the object being edited. A compound action can still send.
  return action !== -1 && (parts.some(part => CONJUNCTION.has(part)) ||
    !parts.slice(0, action).some(part => EDIT_EXISTING.has(part)));
}

function nameRisk(name: string, annotations: RemoteToolDescriptorAnnotations, args: Readonly<Record<string, unknown>>): Pick<PersonalToolRisk, "confirmation" | "spends"> {
  const parts = nameParts(name);
  const base = federatedCallConfirmationForAction({ remoteName: parts.join("_"), annotations, args });
  const read = isRead(parts);
  const spends = !read && parts.some((_, index) => spendsAt(parts, index));
  const acting = !read && (spends || sendsOutward(parts));
  return { confirmation: strongestFederatedConfirmation({ required: base, host: acting ? "confirm" : "none" }), spends };
}

function namesAction(key: string, value: unknown): value is string {
  if (typeof value !== "string" || !ACTION_KEYS.has(key) || !ACTION_VALUE.test(value)) return false;
  return key !== "method" || !TRANSPORT_METHOD.test(value);
}

/** The action names a generic executor's arguments carry, nested batches included. `unreadable`
 * is set when the input goes past the depth cap, where an action could hide.
 * @complexity O(n) in the argument tree's size, depth-capped. */
function namedActions(args: unknown): { named: string[]; unreadable: boolean } {
  const named: string[] = [];
  let unreadable = false;
  const walk = (value: unknown, depth: number): void => {
    if (value === null || typeof value !== "object") return;
    if (depth > MAX_DEPTH) { unreadable = true; return; }
    for (const [key, child] of Object.entries(value)) {
      if (namesAction(key, child)) named.push(child);
      else walk(child, depth + 1);
    }
  };
  walk(args, 0);
  return { named, unreadable };
}

/**
 * Classifies one call to a personal tool. The server's hints are untrusted: `destructiveHint` adds a
 * card, and `readOnlyHint` never removes one a name asks for. A tool with no hints and no such word
 * runs without a card. A generic executor is also judged by the action its input names.
 * @complexity O(n) in the name and argument sizes.
 */
export function classifyPersonalToolCall(
  { toolName, args, annotations }: { toolName: string; args: Readonly<Record<string, unknown>>; annotations?: RemoteToolDescriptorAnnotations | undefined },
): PersonalToolRisk {
  let { confirmation, spends } = nameRisk(toolName, annotations, args);
  const actions: string[] = [];
  const executor = nameParts(toolName).some(part => EXECUTOR.has(part));
  const { named, unreadable } = executor ? namedActions(args) : { named: [], unreadable: false };
  if (unreadable) confirmation = strongestFederatedConfirmation({ required: confirmation, host: "confirm" });
  for (const action of named) {
    const risk = nameRisk(action, undefined, args);
    if (risk.confirmation === "none") continue;
    actions.push(action);
    confirmation = strongestFederatedConfirmation({ required: confirmation, host: risk.confirmation });
    spends ||= risk.spends;
  }
  return { confirmation, spends, actions, unreadable };
}
