import { canonicalJson } from "@jini-ai/core/records";
import { ForbiddenError } from "./errors.js";
import { readOwnerBag } from "./field-validation.js";
import type { EntryRecord } from "./types.js";
import type { BeforeEntryWrite } from "./write-service.js";

export interface EntryFieldRule {
  readonly owner: string;
  readonly field: string;
}

/** Restricts additions, edits, and removals of configured fields on collection writes. */
export function createEntryFieldWritePolicy({ rulesByType, canWrite }: {
  rulesByType: ReadonlyMap<string, readonly EntryFieldRule[]>;
  canWrite: (input: { principalId: string; entry: Readonly<EntryRecord>; rule: EntryFieldRule }) => Promise<boolean>;
}): BeforeEntryWrite {
  return async ({ current, proposed, principalId }) => {
    const rules = rulesByType.get(proposed.type) ?? [];
    for (const rule of rules) {
      // Check the stored entry so a proposed ownership change cannot affect its own authorization.
      if (fieldChanged({ rule, current, proposed }) && !await canWrite({ principalId, entry: current ?? proposed, rule })) {
        return new ForbiddenError({ message: "You cannot change one or more fields on this entry." });
      }
    }
  };
}

function fieldChanged({ rule, current, proposed }: {
  rule: EntryFieldRule;
  current: Readonly<EntryRecord> | null;
  proposed: Readonly<EntryRecord>;
}): boolean {
  const before = readOwnerBag({ fieldsJson: current?.fieldsJson, owner: rule.owner });
  const after = readOwnerBag({ fieldsJson: proposed.fieldsJson, owner: rule.owner });
  const previous = before && Object.hasOwn(before, rule.field) ? before[rule.field] : undefined;
  const next = after && Object.hasOwn(after, rule.field) ? after[rule.field] : undefined;
  // Removing a field counts as a write. Compare nested JSON independently of key order.
  if (previous === undefined || next === undefined) return previous !== next;
  return canonicalJson({ value: previous }) !== canonicalJson({ value: next });
}

/** Evaluate independent write policies in order, stopping at the first refusal. */
export function composeEntryWritePolicies(...policies: readonly BeforeEntryWrite[]): BeforeEntryWrite {
  return async input => {
    for (const policy of policies) {
      const refusal = await policy(input);
      // Later policies may use additional data reads, so stop once the write has been refused.
      if (refusal) return refusal;
    }
  };
}
