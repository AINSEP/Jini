import { useState } from "react";
import { addDraftField, removeDraftField, updateDraftField, type DraftField } from "../rules.js";
import type { CollectionsHostKit } from "../collections-host-kit.js";

export interface DraftFieldsEditor {
  fields: DraftField[];
  updateField: (required: { rowId: number; patch: Partial<DraftField> }, optional?: Record<string, never>) => void;
  removeField: (required: { rowId: number }, optional?: Record<string, never>) => void;
  addField: () => void;
}

export function useDraftFields({ initialize, kit }: { initialize: () => DraftField[]; kit: CollectionsHostKit }): DraftFieldsEditor {
  // Keep initialization lazy: row ids must come from the host's shared allocator only on mount.
  const [fields, setFields] = useState(initialize);
  function updateField({ rowId, patch }: { rowId: number; patch: Partial<DraftField> }, _optional = {}) {
    setFields((current) => updateDraftField({ fields: current, rowId, patch }));
  }
  function removeField({ rowId }: { rowId: number }, _optional = {}) {
    setFields((current) => removeDraftField({ fields: current, rowId }));
  }
  function addField() {
    setFields((current) => addDraftField({ fields: current, kit }));
  }
  return { fields, updateField, removeField, addField };
}
