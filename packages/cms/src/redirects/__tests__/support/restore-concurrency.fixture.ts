import Database from "better-sqlite3";
import { sql } from "kysely";
import { sqliteKernel } from "@jini-ai/db/kernel/sqlite";
import { createVerifiedOrigin, InMemoryOriginSettingRepo, OriginRegistry } from "@jini-ai/core/contracts/server/verified-origin";
import { createTrashService, InMemoryTrashRepo, type TrashPort } from "../../../trash/index.js";
import { createRedirectTrashAdapter } from "../../../trash/site/adapters/redirect.js";
import { redirectMatcher } from "../../matcher.js";
import { SqlRedirectRepo } from "../../sql/repo.js";
import type { RedirectsWriteDeps } from "../../redirects.js";
import type { RedirectRecord } from "../../types.js";
import { InMemoryOutbox } from "./events.fixture.js";
import { concurrentMarkerKernel } from "./concurrent-marker-kernel.fixture.js";
import { createTables } from "./redirects-tables.fixture.js";

export const WORKSPACE_ID = "restore-site";
export const AT = "2026-11-29T00:00:00.000Z";
export const input = { workspaceId: WORKSPACE_ID, actorId: "owner", matchType: "wildcard" as const, fromPattern: "/created/*", toTarget: "/landing", statusCode: 301 as const };

export function wildcard({ id }: { id: string }): RedirectRecord {
  return { ...input, id, fromPattern: `/${id}/*`, status: "active", override: false, priority: 0, source: "manual",
    createdByPrincipal: "owner", createdAt: AT, updatedAt: AT, version: 1 };
}

function writeDeps({ repo, trash, trashRepo }: { repo: SqlRedirectRepo; trash: TrashPort; trashRepo: InMemoryTrashRepo }): RedirectsWriteDeps {
  const originRegistry = new OriginRegistry({ repo: new InMemoryOriginSettingRepo({ seeds: [{ workspaceId: WORKSPACE_ID,
    origin: createVerifiedOrigin({ scheme: "https", host: "trusted.example", verifiedAt: AT, source: "workspace-setting" }), redirectAllowlist: [] }] }) });
  let ids = 0;
  return { repo, db: repo, transaction: (work) => repo.transaction(work), matcher: redirectMatcher, originRegistry,
    reservedSegments: new Set(["admin", "api"]), clock: { nowMs: () => Date.parse(AT) },
    idGen: { newId: () => `created-${++ids}` }, outbox: new InMemoryOutbox(),
    remove: async () => { throw new Error("This fixture only restores and creates redirects."); },
    isInTrash: async ({ workspaceId, id }) => (await trashRepo.findByEntity({ workspaceId, entityType: "redirect", entityId: id })) !== null,
    restore: ({ workspaceId, id, at, actor }) => trash.restore({ workspaceId, entityType: "redirect", entityId: id, at }, { actor }),
  };
}

export async function restoreHarness({ hiddenIds }: { hiddenIds: string[] }) {
  const base = sqliteKernel<unknown>({ source: new Database(":memory:") });
  await createTables(base, "sqlite");
  const schedule = concurrentMarkerKernel({ base });
  const repo = new SqlRedirectRepo({ kernel: schedule.kernel, tables: { redirects: "redirects", revisions: "redirect_revisions" } });
  const trashRepo = new InMemoryTrashRepo({});
  const adapter = createRedirectTrashAdapter({ store: schedule.kernel, tables: { redirects: "redirects", revisions: "redirect_revisions", hits: "unused_hits" } });
  let ids = 0;
  const trash = createTrashService({ repo: trashRepo, adapters: new Map([["redirect", adapter]]),
    transaction: ({ work }) => schedule.kernel.transaction(work), idGen: { newId: () => `trash-${++ids}` }, entityPolicy: ({ entityType }) => entityType === "redirect",
  }, { retentionDays: 30 });
  for (const id of hiddenIds) {
    await repo.insertRedirect(wildcard({ id }));
    await trash.trash({ workspaceId: WORKSPACE_ID, entityType: "redirect", entityId: id, at: AT,
      actor: { principalId: "owner" }, display: { title: `/${id}/*` }, expectedVersion: 1 });
  }
  // Direct fixture seeding leaves exactly one slot, without 499 service calls and revisions.
  await base.execute(sql`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 499)
    INSERT INTO redirects (id, workspace_id, match_type, from_pattern, to_target, status_code, status, override, priority, source, created_by_principal, created_at, updated_at, version)
    SELECT 'seed-' || n, ${WORKSPACE_ID}, 'wildcard', '/existing-seed-' || n || '/*', '/landing', 301, 'active', 0, 0, 'manual', 'owner', ${AT}, ${AT}, 1 FROM seq`);
  return { base, schedule, repo, trash, trashRepo, deps: writeDeps({ repo, trash, trashRepo }) };
}
