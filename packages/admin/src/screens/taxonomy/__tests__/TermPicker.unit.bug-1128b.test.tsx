import { expect, it } from "vitest";
import type { AdminTerm } from "../api/taxonomy-api.types.js";
import { termListView } from "../rules.js";

function term(id: string, name: string): AdminTerm {
  return { id, name, taxonomyId: "topics", parentId: null, status: "active", updatedAt: "2026-01-01T00:00:00.000Z", version: 1 };
}

it("BUG Q-JB01-1: search reveals an exact unselected match even when pinned terms fill the expanded list", () => {
  const tagged = Array.from({ length: 100 }, (_, i) => term(`tag-${i}`, `Topic ${i}`));
  const selected = new Set(tagged.map(({ id }) => id));
  const match = term("astronomy", "Astronomy");
  const view = termListView({ terms: [...tagged, match], pinned: selected, selected, expanded: true, query: "Astronomy" });
  expect(view.searchable).toBe(true);
  expect(view.shown.filter(({ id }) => !selected.has(id))).toEqual([match]);
  expect(view.shown.filter(({ id }) => selected.has(id))).toEqual(tagged);
});
