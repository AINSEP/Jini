import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";

import { getWidgetInstance, loadWhereUsedSources, toWhereUsedResponse, type EntryRefsRepoPort, type WhereUsedResponse, type WidgetInstanceEntry, type WhereUsedSourceDeps } from "../../../widgets/index.js";
import { rejectWidgetError } from "../../http/widgets.js";
import type { WidgetListRouteDeps } from "./list.js";
import { widgetActorId, type WidgetRoutePrincipal } from "./shared.js";

/** The deps this route reads. */
interface WidgetGetRouteDeps extends WidgetListRouteDeps {
  entryRefsRepo: Pick<EntryRefsRepoPort, "findByTarget">;
  postRepo?: WhereUsedSourceDeps["postRepo"];
}

export interface WidgetGetResponse { widget: WidgetInstanceEntry; revisions: []; whereUsed: WhereUsedResponse }

/**
 * GET one widget instance (SPEC-043 REQ-04), plus its REQ-34 where-used disclosure — the exact
 * data `ui.spec.md`'s `WhereUsedBanner` needs, folded into the same response so the editor screen
 * needs one round-trip, not two.
 */
export const widgetGetRoute = defineJsonRoute<{ id: string }, WidgetGetResponse, WidgetGetRouteDeps, WidgetRoutePrincipal>({
  method: "get",
  path: "/api/admin/v1/workspaces/:workspaceId/widgets/:id",
  parse: (raw) => ok({ value: { id: String(raw.params.id) } }),
  handle: async ({ input, deps, context }) => {
    try {
      const { instance, revisions } = await getWidgetInstance({
        deps: { entryRepo: deps.entryRepo, authorize: deps.authorize },
        input: { workspaceId: deps.workspaceId, actor: { principalId: widgetActorId({ context }) }, widgetInstanceId: input.id },
      });
      const refs = await deps.entryRefsRepo.findByTarget({ workspaceId: deps.workspaceId, targetKind: "entry", targetId: instance.id });
      const sources = await loadWhereUsedSources({ refs, workspaceId: deps.workspaceId, deps });
      return ok({ value: { widget: instance, revisions, whereUsed: toWhereUsedResponse({ refs }, { sources }) } });
    } catch (err) {
      return rejectWidgetError({ err, outwardErrorMessage: deps.outwardErrorMessage });
    }
  },
});
