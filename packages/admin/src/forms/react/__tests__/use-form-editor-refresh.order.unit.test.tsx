import { expect, it, vi } from "vitest";
import { act, renderHook } from "./harness.js";

import type { AdminFormDefinition } from "../../models.js";
import { createFormEditorController } from "../../controllers/form-editor.controller.js";
import { fakeFormsCatalog } from "../../__tests__/fakes/forms-catalog.js";
import { useFormEditorGeneration, useFormEditorRefresh } from "../hooks/use-form-editor-refresh.hooks.js";

/** An unversioned form carries no order of its own, so the order the reads started in decides. The
 *  query is a host port: this one hands results over in whatever order they arrive. */

const definition = (name: string): AdminFormDefinition => ({
  id: "f1", name, slug: "contact", fields: [], notify: { enabled: false, recipients: [] }, status: "active",
  createdAt: "2026-08-01T00:00:00.000Z", updatedAt: "2026-08-01T00:00:00.000Z",
});

it("an earlier read arriving after a later one does not overwrite it", () => {
  const stateController = createFormEditorController({ catalog: fakeFormsCatalog() });
  const refetch = vi.fn();
  const hook = renderHook(({ data }) => {
    const generation = useFormEditorGeneration({ formId: "f1" });
    useFormEditorRefresh({ stateController, formId: "f1", isNew: false, generation, list: { data, isFetching: false, refetch } });
    return generation;
  }, { initialProps: { data: undefined as Parameters<typeof useFormEditorRefresh>[0]["list"]["data"] } });

  const early = hook.result.current.readTag();
  const late = hook.result.current.readTag();
  act(() => hook.rerender({ data: { data: definition("Later"), read: late } as never }));
  act(() => hook.rerender({ data: { data: definition("Earlier"), read: early } as never }));

  expect(stateController.getSnapshot().name).toBe("Later");
  expect(refetch).not.toHaveBeenCalled();
});
