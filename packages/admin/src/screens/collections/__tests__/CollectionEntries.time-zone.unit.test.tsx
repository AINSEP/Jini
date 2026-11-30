// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { renderWithAdminKit } from "../../../react/__tests__/render-with-admin-kit.js";

it("renders absolute entry timestamps in UTC when the runtime resolves no viewer time zone", async () => {
  const resolved = Intl.DateTimeFormat().resolvedOptions();
  const zone = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ ...resolved, timeZone: "" });
  // The screen resolves its viewer zone once at module load; formatting itself stays real.
  const { CollectionEntries: Screen } = await import("../CollectionEntries.js").finally(() => zone.mockRestore());
  renderWithAdminKit(<Screen contentTypeKey="recipe" StatusLabel={({ value }) => <>{value}</>} publishButton={null}
    useCollectionEntriesHook={() => ({
      contentType: { workspaceId: "w", key: "recipe", label: "Recipes", status: "active", fields: [], version: 1 },
      entries: [{ id: "e1", workspaceId: "w", type: "recipe", slug: "waffles", title: "Waffles", status: "draft",
        bodyJson: null, fieldsJson: {}, publishedAt: null, createdAt: "2026-08-01T00:00:00Z", updatedAt: "2026-08-02T01:30:00+02:00", version: 1 }],
      error: null, t: ({ key }) => key,
    })} />);
  expect(screen.getByRole("cell", { name: "2026-08-01 23:30" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Waffles" })).toHaveAttribute("href", "/admin/collections/recipe/waffles");
});
