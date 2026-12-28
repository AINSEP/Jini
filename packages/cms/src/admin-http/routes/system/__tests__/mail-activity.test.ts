import { ToolInputError } from "@jini-ai/core";
import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import { describe, expect, it } from "vitest";
import {
  mailActivityGetRoute, mailActivityListRoute, mailAutomationsRoute, mailCaptureClearRoute, type MailCaptureClearRouteDeps, mailFeedbackRoute, mailSuppressionRemoveRoute, mailSuppressionsListRoute, mailUsesRoute,
  type MailActivityFailure, type MailActivityGetRouteDeps, type MailActivityListRouteDeps, type MailFeedbackRouteDeps,
  type MailSuppressionRemoveRouteDeps, type MailSuppressionsListRouteDeps, type MailUsesRouteDeps,
} from "../mail-activity.js";
import { PRINCIPAL, raw, recordingAuthorize, refusalOf, signal } from "./mail-test-helpers.js";

const BASE = "/api/admin/v1/workspaces/:workspaceId/system";
type AllDeps = MailUsesRouteDeps & MailActivityListRouteDeps & MailActivityGetRouteDeps & MailSuppressionsListRouteDeps & MailSuppressionRemoveRouteDeps & MailFeedbackRouteDeps;

interface Seen { permissionChecks: unknown[]; listed: unknown[]; fetched: unknown[]; suppressions: unknown[]; planned: unknown[]; removed: unknown[] }

function makeDeps(overrides: Partial<AllDeps> = {}): AllDeps & { seen: Seen } {
  const seen: Seen = { permissionChecks: [], listed: [], fetched: [], suppressions: [], planned: [], removed: [] };
  return {
    classifyMailActivityError: () => undefined,
    statusPermission: "test.status",
    checkPermission: async (required) => { seen.permissionChecks.push(required); return { allowed: true, reason: "ok" }; },
    readMailUseReadiness: async () => ({ uses: ["u"] }),
    listMailActivity: async (required) => { seen.listed.push(required); return { items: [] }; },
    getMailActivity: async (required) => { seen.fetched.push(required); return { id: "a1" }; },
    listMailSuppressions: async (required) => { seen.suppressions.push(required); return { items: [] }; },
    planSuppressionRemoval: async (required) => {
      seen.planned.push(required);
      return { plan: { revision: "r1", address: "a@b.co" }, revision: "r1", remove: async () => { seen.removed.push("removed"); return { removed: true }; } };
    },
    readMailFeedbackSetup: async () => ({ ready: true }),
    seen,
    ...overrides,
  };
}

const ROUTES = [
  { name: "mail-uses", route: mailUsesRoute, method: "get", path: `${BASE}/mail-uses`, input: {} },
  { name: "mail-activity", route: mailActivityListRoute, method: "get", path: `${BASE}/mail-activity`, input: { query: { limit: "5" } } },
  { name: "mail-activity/:activityId", route: mailActivityGetRoute, method: "get", path: `${BASE}/mail-activity/:activityId`, input: { activityId: "a1" } },
  { name: "mail-suppressions", route: mailSuppressionsListRoute, method: "get", path: `${BASE}/mail-suppressions`, input: { query: {} } },
  { name: "mail-suppressions/remove", route: mailSuppressionRemoveRoute, method: "post", path: `${BASE}/mail-suppressions/remove`, input: { body: { confirmed: true, revision: "r1" } } },
  { name: "mail-feedback", route: mailFeedbackRoute, method: "get", path: `${BASE}/mail-feedback`, input: {} },
] as const;

/** Drive one route's handler through the shared deps, as the host would. */
const run = (route: (typeof ROUTES)[number], deps: AllDeps, input: unknown = route.input, context: { id: string } | null = PRINCIPAL, reporter?: ReturnType<typeof createRecordingReporter>["reporter"]) =>
  (route.route.handle as (a: unknown, b: unknown) => Promise<unknown>)({ input, deps, context: context ?? undefined, authorize: recordingAuthorize().authorize }, { signal, reporter });
const recordingReporter = () => createRecordingReporter({ ids: ["ERR-1111-1111-1111-0001"], iso: "2026-01-01T00:00:00.000Z" });

describe("mail activity route specs", () => {
  it.each(ROUTES)("$name keeps its method and byte-identical path, with no status or body cap of its own", ({ route, method, path }) => {
    expect([route.method, route.path]).toEqual([method, path]);
    expect(route.successStatus).toBeUndefined();
    expect(route.maxBodyBytes).toBeUndefined();
  });

  it("parses each route's input: the query, the :activityId param (unset stays undefined) and the body object", () => {
    expect(mailUsesRoute.parse(raw())).toEqual({ ok: true, value: {} });
    expect(mailFeedbackRoute.parse(raw())).toEqual({ ok: true, value: {} });
    expect(mailActivityListRoute.parse(raw({ query: { outcome: "failed" } }))).toEqual({ ok: true, value: { query: { outcome: "failed" } } });
    expect(mailSuppressionsListRoute.parse(raw({ query: { scope: "all" } }))).toEqual({ ok: true, value: { query: { scope: "all" } } });
    expect(mailActivityGetRoute.parse(raw({ params: { activityId: "a1" } }))).toEqual({ ok: true, value: { activityId: "a1" } });
    expect(mailActivityGetRoute.parse(raw())).toEqual({ ok: true, value: { activityId: undefined } });
    expect(mailSuppressionRemoveRoute.parse(raw({ body: { address: "a@b.co" } }))).toEqual({ ok: true, value: { body: { address: "a@b.co" } } });
  });

  it.each([[undefined], [null], [[1]], ["text"], [7]])("treats the non-object remove body %j as an empty object", (body) => {
    expect(mailSuppressionRemoveRoute.parse(raw({ body }))).toEqual({ ok: true, value: { body: {} } });
  });

  it.each([["mail-uses", mailUsesRoute, { uses: ["u"] }], ["mail-feedback", mailFeedbackRoute, { ready: true }]] as const)(
    "%s answers the host report under the status permission, asked as the principal", async (_name, route, report) => {
      const deps = makeDeps();
      expect(await (route.handle as (a: unknown) => Promise<unknown>)({ input: {}, deps, context: PRINCIPAL })).toEqual({ ok: true, value: report });
      expect(deps.seen.permissionChecks).toEqual([{ principalId: "principal-1", permission: "test.status" }]);
    },
  );

  it.each([["mail-uses", 0], ["mail-feedback", 5]])("%s answers a denied status permission as a 403 naming it, without the principal, and reads nothing", async (_name, index) => {
    let reads = 0;
    const deps = makeDeps({ checkPermission: async () => ({ allowed: false, reason: "no_grant" }), readMailUseReadiness: async () => { reads += 1; return {}; }, readMailFeedbackSetup: async () => { reads += 1; return {}; } });
    expect(await refusalOf(() => run(ROUTES[index]!, deps))).toEqual({ status: 403, body: {
      error: "not authorized for 'test.status' (no_grant)", code: "FORBIDDEN", details: { permission: "test.status", reason: "no_grant" },
    } });
    expect(reads).toBe(0);
  });

  it("lists activity and suppressions as the principal with the raw query (the host reads it, so a bad query is its 400)", async () => {
    const deps = makeDeps();
    expect(await run(ROUTES[1], deps)).toEqual({ ok: true, value: { items: [] } });
    expect(await run(ROUTES[3], deps, { query: { search: "x" } })).toEqual({ ok: true, value: { items: [] } });
    expect(deps.seen.listed).toEqual([{ principalId: "principal-1", input: { limit: "5" } }]);
    expect(deps.seen.suppressions).toEqual([{ principalId: "principal-1", input: { search: "x" } }]);
  });

  it("answers one send's detail, passing the unvalidated id to the host, and 404 when none exists", async () => {
    const deps = makeDeps();
    expect(await run(ROUTES[2], deps)).toEqual({ ok: true, value: { id: "a1" } });
    expect(await run(ROUTES[2], deps, { activityId: undefined })).toEqual({ ok: true, value: { id: "a1" } });
    expect(deps.seen.fetched).toEqual([{ principalId: "principal-1", activityId: "a1" }, { principalId: "principal-1", activityId: undefined }]);
    const missing = makeDeps({ getMailActivity: async () => undefined });
    expect(await refusalOf(() => run(ROUTES[2], missing))).toEqual({ status: 404, body: { error: "no such email send", code: "NOT_FOUND" } });
  });

  it("previews a suppression removal unless confirmed is exactly true, and never removes then", async () => {
    const deps = makeDeps();
    const preview = { ok: true, value: { removed: false, confirmationRequired: true, plan: { revision: "r1", address: "a@b.co" } } };
    expect(await run(ROUTES[4], deps, { body: { address: "a@b.co" } })).toEqual(preview);
    expect(await run(ROUTES[4], deps, { body: { confirmed: "true", revision: "r1" } })).toEqual(preview);
    expect(deps.seen.removed).toEqual([]);
    expect(deps.seen.planned).toEqual([{ principalId: "principal-1", input: { address: "a@b.co" } }, { principalId: "principal-1", input: { confirmed: "true", revision: "r1" } }]);
  });

  it("removes only on confirmed: true with the reviewed revision, else asks the person to review again (400)", async () => {
    const deps = makeDeps({ classifyMailActivityError: () => ({ kind: "unavailable", message: "private service detail" }) });
    expect(await run(ROUTES[4], deps)).toEqual({ ok: true, value: { removed: true } });
    expect(deps.seen.removed).toEqual(["removed"]);
    const { reporter, reports } = recordingReporter();
    for (const body of [{ confirmed: true }, { confirmed: true, revision: "old" }]) {
      const answer = await refusalOf(() => run(ROUTES[4], deps, { body }, PRINCIPAL, reporter));
      expect(answer).toEqual({ status: 400, body: {
        error: "Suppression changed or no reviewed revision was supplied. Review and confirm the current suppression.", code: "INVALID_INPUT",
      } });
      expect(JSON.stringify(answer)).not.toContain("ERR-");
    }
    expect(reports).toHaveLength(0);
    expect(deps.seen.removed).toEqual(["removed"]);
  });

  describe.each(ROUTES)("$name error ladder", (entry) => {
    it("answers a caller error (ToolInputError) as a 400 INVALID_INPUT with its own message and no record", async () => {
      const boom = async () => { throw new ToolInputError({ message: "bad input" }); };
      const deps = makeDeps({ readMailUseReadiness: boom, listMailActivity: boom, getMailActivity: boom, listMailSuppressions: boom, planSuppressionRemoval: boom, readMailFeedbackSetup: boom });
      const { reporter, reports } = recordingReporter();
      const answer = await refusalOf(() => run(entry, deps, entry.input, PRINCIPAL, reporter));
      expect(answer).toEqual({ status: 400, body: { error: "bad input", code: "INVALID_INPUT" } });
      expect(JSON.stringify(answer)).not.toContain("ERR-");
      expect(reports).toHaveLength(0);
    });

    it.each<[string, MailActivityFailure, { status: number; body: unknown }, number]>([
      ["forbidden", { kind: "forbidden", permission: "mail.activity.read" }, { status: 403, body: {
        error: "not authorized for 'mail.activity.read' (no_grant)", code: "FORBIDDEN", details: { permission: "mail.activity.read", reason: "no_grant" } } }, 0],
      ["unavailable", { kind: "unavailable", message: "no activity repo" }, { status: 503, body: { error: "Mail activity is unavailable. Check the site mail settings. (error ERR-1111-1111-1111-0001)", code: "MAIL_ACTIVITY_UNAVAILABLE" } }, 1],
    ])("answers the host's %s classification", async (_kind, failure, expected, recorded) => {
      const fault = new Error("domain fault");
      const boom = async () => { throw fault; };
      const deps = makeDeps({ classifyMailActivityError: ({ error }) => (error === fault ? failure : undefined), readMailUseReadiness: boom, listMailActivity: boom, getMailActivity: boom, listMailSuppressions: boom, planSuppressionRemoval: boom, readMailFeedbackSetup: boom });
      const { reporter, reports } = recordingReporter();
      expect(await refusalOf(() => run(entry, deps, entry.input, PRINCIPAL, reporter))).toEqual(expected);
      expect(reports).toHaveLength(recorded);
    });

    it("rethrows an unclassified fault unchanged for the host's 500", async () => {
      const boom = async () => { throw new Error("unexpected"); };
      const deps = makeDeps({ readMailUseReadiness: boom, listMailActivity: boom, getMailActivity: boom, listMailSuppressions: boom, planSuppressionRemoval: boom, readMailFeedbackSetup: boom });
      await expect(run(entry, deps)).rejects.toThrow("unexpected");
    });

    it("fails closed without an authenticated principal", async () => {
      await expect(run(entry, makeDeps(), entry.input, null)).rejects.toThrow(/no authenticated principal/);
    });
  });
});

it("clears only the reviewed capture revision, previewing first and preserving captures on stale confirmation", async () => {
  const captured = new Set(["test-email-1", "test-email-2"]);
  const plans: unknown[] = [];
  const deps: MailCaptureClearRouteDeps = {
    classifyMailActivityError: () => undefined,
    planCaptureClear: async (input) => {
      plans.push(input);
      const reviewed = [...captured];
      return {
        plan: { count: reviewed.length, newestAt: "2026-11-26T11:00:00.000Z" },
        revision: reviewed.join(","),
        clear: async () => ({ cleared: true, deleted: reviewed.filter((id) => captured.delete(id)).length }),
      };
    },
  };
  const { reporter, reports } = recordingReporter();
  const post = async (body: unknown) => {
    const parsed = await mailCaptureClearRoute.parse(raw({ body }));
    if (!parsed.ok) throw new Error("mail capture parse should accept the body");
    return mailCaptureClearRoute.handle({ input: parsed.value, deps, context: PRINCIPAL }, { signal, reporter });
  };
  expect(await post({ confirmed: "true", revision: 2 })).toEqual({ ok: true, value: {
    cleared: false, confirmationRequired: true,
    plan: { count: 2, newestAt: "2026-11-26T11:00:00.000Z" }, revision: "test-email-1,test-email-2",
  } });
  captured.add("test-email-3");
  const stale = await refusalOf(() => post({ confirmed: true, revision: "test-email-1,test-email-2" }));
  expect(stale).toEqual({ status: 400, body: {
    error: "Captured test emails changed or no reviewed revision was supplied. Review and confirm again.", code: "INVALID_INPUT",
  } });
  expect(JSON.stringify(stale)).not.toContain("ERR-");
  expect(reports).toHaveLength(0);
  expect(captured).toEqual(new Set(["test-email-1", "test-email-2", "test-email-3"]));
  expect(await post({ confirmed: true, revision: "test-email-1,test-email-2,test-email-3" }))
    .toEqual({ ok: true, value: { cleared: true, deleted: 3 } });
  expect(captured).toEqual(new Set());
  expect(plans).toEqual(Array.from({ length: 3 }, () => ({ principalId: "principal-1" })));
});

it("loads automations as the authenticated principal only after the status permission", async () => {
  const calls: string[] = [];
  const listMailAutomations = async ({ principalId }: { principalId: string }) => {
    calls.push(principalId);
    return [];
  };
  const input = { input: {}, context: PRINCIPAL };
  await expect(mailAutomationsRoute.handle({ ...input, deps: { ...makeDeps(), listMailAutomations } }))
    .resolves.toEqual({ ok: true, value: { automations: [] } });
  const denied = makeDeps({ checkPermission: async () => ({ allowed: false, reason: "no_grant" }) });
  await expect(refusalOf(async () => mailAutomationsRoute.handle({ ...input, deps: { ...denied, listMailAutomations } })))
    .resolves.toMatchObject({ status: 403 });
  expect(calls).toEqual([PRINCIPAL.id]);
});
