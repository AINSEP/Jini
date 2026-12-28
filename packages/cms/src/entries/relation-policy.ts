import { isTrashed } from "@jini-ai/core/contracts/site/soft-delete";
import { EntryFieldValidationError } from "./errors.js";
import { readOwnerBag } from "./field-validation.js";
import type { EntryRecord } from "./types.js";
import type { BeforeEntryWrite } from "./write-service.js";

type RelationTarget = EntryRecord & { deletedAt?: string | null };
type RelationLookup = { findById(input: { workspaceId: string; id: string }): Promise<RelationTarget | null> };

export interface EntryRelationRule {
  readonly owner: string;
  readonly field: string;
  readonly targetType: string;
}

/** Checks changed relation fields against live, readable entries in the same workspace. */
export function createEntryRelationPolicy({ rulesByType, repo, canReference }: {
  rulesByType: ReadonlyMap<string, readonly EntryRelationRule[]>;
  repo: RelationLookup;
  canReference: (input: { principalId: string; target: Readonly<EntryRecord> }) => Promise<boolean>;
}): BeforeEntryWrite {
  return async ({ current, proposed, principalId }) => {
    const rules = rulesByType.get(proposed.type) ?? [];
    const fieldErrors: Array<{ field: string; reason: string }> = [];
    for (const { owner, field, targetType } of rules) {
      const previous = readOwnerBag({ fieldsJson: current?.fieldsJson, owner });
      const next = readOwnerBag({ fieldsJson: proposed.fieldsJson, owner });
      const id = next?.[field];
      // An omitted optional reference or an unchanged legacy reference leaves no new link.
      if (id === undefined || previous?.[field] === id) continue;
      const available = await isAvailableTarget({ repo, canReference, principalId, workspaceId: proposed.workspaceId, id, targetType });
      // Use one refusal for missing, hidden and wrong-type records so callers cannot probe them.
      if (!available) fieldErrors.push({ field, reason: "The related entry is unavailable." });
    }
    return fieldErrors.length === 0 ? undefined : new EntryFieldValidationError({ fieldErrors });
  };
}

async function isAvailableTarget({ repo, canReference, principalId, workspaceId, id, targetType }: {
  repo: RelationLookup;
  canReference: Parameters<typeof createEntryRelationPolicy>[0]["canReference"];
  principalId: string;
  workspaceId: string;
  id: unknown;
  targetType: string;
}): Promise<boolean> {
  // Existing relation fields use a string ID, so look up only nonempty values.
  if (typeof id !== "string" || id.length === 0) return false;
  const target = await repo.findById({ workspaceId, id });
  // Check scope again because repository implementations are host-provided.
  if (!target || target.workspaceId !== workspaceId || target.type !== targetType || isTrashed(target)) return false;
  return canReference({ principalId, target });
}
