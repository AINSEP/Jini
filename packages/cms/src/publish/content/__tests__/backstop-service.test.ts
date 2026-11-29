import { describe, expect, it, vi } from "vitest";
import { createBackstopService, mayUseBackstop } from "../backstop-service.js";
import type { BackstopServicePolicy } from "../backstop-service.js";
import type { BackstopAuditRecord, BackstopAuditPort, PackedEntity } from "../../transfer/index.js";

const policy: BackstopServicePolicy = {
  checkRawValues: ({ values }) => (Object.values(values).some((v) => typeof v === "string" && v.includes("sk-live")) ? "looks like a key" : null),
  gapLabelFor: ({ item }) => (item.entityType === "raw-row" ? `table:${item.table}` : `folder:${item.relPath}`),
  limits: { rows: 200, files: 50, bytes: 50 * 1024 * 1024 },
  copy: { selectionLimit: "Choose at most 200 rows and 50 files per send.", bundleLimit: "Choose at most 200 rows and 50 files totaling at most 50 MB per send." },
};
const redact = ({ text }: { text: string }) => ({ text: text.replace(/sk-live-\w+/g, "[redacted]") });
const { validateBackstopRequest, runAuditedBackstop, readBackstopMetadata } = createBackstopService({ policy, redact });

describe("backstop service", () => {
  it("wrong typed host and a short reason are rejected with plain exact text", () => {
    const body = { reason: "Emergency footer fix", typedHost: "wrong.example", rows: [{ table: "p_widgets", pk: { id: "x" } }], files: [] };
    expect(validateBackstopRequest({ body, destinationHost: "live.example" })).toEqual({ error: "Type live.example to confirm where this send will go." });
    expect(validateBackstopRequest({ body: { ...body, typedHost: "live.example", reason: "short" }, destinationHost: "live.example" })).toEqual({ error: "Explain why you need this send in at least 10 characters." });
    expect(validateBackstopRequest({ body: { ...body, typedHost: "live.example" }, destinationHost: "live.example" })).toEqual({
      request: { reason: body.reason, typedHost: "live.example", selection: { rows: body.rows, files: [] } },
    });
  });

  it("an omitted rows or files list is read as an empty list, not a malformed body", () => {
    const rows = [{ table: "p_widgets", pk: { id: "x" } }];
    expect(validateBackstopRequest({ body: { reason: "Emergency footer fix", typedHost: "live.example", rows }, destinationHost: "live.example" })).toEqual({
      request: { reason: "Emergency footer fix", typedHost: "live.example", selection: { rows, files: [] } },
    });
    expect(validateBackstopRequest({ body: { reason: "Emergency footer fix", typedHost: "live.example", files: ["snippets/a.html"] }, destinationHost: "live.example" })).toEqual({
      request: { reason: "Emergency footer fix", typedHost: "live.example", selection: { rows: [], files: ["snippets/a.html"] } },
    });
  });

  it("row/file/byte caps and duplicate selections cannot widen the send", () => {
    const body = { reason: "Emergency footer fix", typedHost: "live.example", rows: [], files: Array.from({ length: 51 }, (_, i) => `snippets/${i}.html`) };
    expect(validateBackstopRequest({ body, destinationHost: "live.example" })).toEqual({ error: "Choose at most 200 rows and 50 files per send." });
    expect("error" in validateBackstopRequest({ body: { ...body, rows: Array(201).fill({ table: "p_widgets", pk: { id: "x" } }), files: [] }, destinationHost: "live.example" })).toBe(true);
  });

  it("only the owner and built-in admin qualify; custom wildcard roles cannot bypass this", async () => {
    const roles = { list: async () => [{ isBuiltin: false, name: "admin" }] };
    expect(await mayUseBackstop({ actorId: "editor", ownerId: "owner", roles })).toBe(false);
    expect(await mayUseBackstop({ actorId: "owner", ownerId: "owner", roles })).toBe(true);
    expect(await mayUseBackstop({ actorId: "admin", ownerId: "owner", roles: { list: async () => [{ isBuiltin: true, name: "admin" }] } })).toBe(true);
  });

  it("source audit persists success AND failure, including the destination run id", async () => {
    const records = new Map<string, BackstopAuditRecord>();
    const audit: BackstopAuditPort = {
      ready: async () => true, save: async ({ record }) => { records.set(record.id, record); },
      get: async ({ id }) => records.get(id) ?? null, gaps: async () => [],
    };
    const record: BackstopAuditRecord = { id: "send-1", workspaceId: "ws", direction: "source", actorId: "admin", destination: "live.example", reason: "Emergency footer fix",
      at: "2026-10-04T00:00:00.000Z", items: [], gapLabels: ["table:p_widgets"], result: "pending", runId: null, details: {}, inverses: [] };
    const success = await runAuditedBackstop({ audit, record, work: async () => ({ runId: "run-dest", value: 42 }) });
    expect(success.value).toBe(42);
    expect(records.get("send-1")?.result).toBe("success");
    expect(records.get("send-1")?.runId).toBe("run-dest");
    await expect(runAuditedBackstop({ audit, record: { ...record, id: "send-2" }, work: async () => { throw new Error("destination refused"); } })).rejects.toThrow(/destination refused/);
    expect(records.get("send-2")?.result).toBe("failure");
    expect(records.get("send-2")?.details.error).toBe("destination refused");
  });

  it("missing audit storage stops before any outbound write", async () => {
    let called = false;
    await expect(runAuditedBackstop({ audit: { ready: async () => false } as BackstopAuditPort, record: {} as BackstopAuditRecord,
      work: async () => { called = true; return {}; } })).rejects.toThrow(/audit storage/);
    expect(called).toBe(false);
  });

  it("a built-in owner role also qualifies; a built-in role with another name does not", async () => {
    expect(await mayUseBackstop({ actorId: "co-owner", ownerId: "owner", roles: { list: async () => [{ isBuiltin: true, name: "owner" }] } })).toBe(true);
    expect(await mayUseBackstop({ actorId: "editor", ownerId: "owner", roles: { list: async () => [{ isBuiltin: true, name: "editor" }] } })).toBe(false);
  });

  it("audit keeps the planned run id when the work returns none, and records a non-Error failure with fixed text", async () => {
    const records = new Map<string, BackstopAuditRecord>();
    const audit: BackstopAuditPort = {
      ready: async () => true, save: async ({ record }) => { records.set(record.id, record); },
      get: async ({ id }) => records.get(id) ?? null, gaps: async () => [],
    };
    const record: BackstopAuditRecord = { id: "send-3", workspaceId: "ws", direction: "source", actorId: "admin", destination: "live.example", reason: "Emergency footer fix",
      at: "2026-10-04T00:00:00.000Z", items: [], gapLabels: [], result: "pending", runId: "run-planned", details: {}, inverses: [] };
    await runAuditedBackstop({ audit, record, work: async () => ({ planned: true }), successResult: "planned" });
    expect(records.get("send-3")?.result).toBe("planned");
    expect(records.get("send-3")?.runId).toBe("run-planned");
    const thrown = { code: "NOT_AN_ERROR" };
    await expect(runAuditedBackstop({ audit, record: { ...record, id: "send-4" }, work: async () => { throw thrown; } })).rejects.toBe(thrown);
    expect(records.get("send-4")?.details.error).toBe("This send failed.");
  });

  it("applies the injected redactor to a failure before it reaches the audit sink", async () => {
    const records = new Map<string, BackstopAuditRecord>();
    const audit: BackstopAuditPort = {
      ready: async () => true, save: async ({ record }) => { records.set(record.id, record); },
      get: async ({ id }) => records.get(id) ?? null, gaps: async () => [],
    };
    const record = { id: "send-5", workspaceId: "ws", direction: "source", actorId: "a", destination: "live.example", reason: "Emergency footer fix",
      at: "2026-10-04T00:00:00.000Z", items: [], gapLabels: [], result: "pending", runId: null, details: {}, inverses: [] } as BackstopAuditRecord;
    await expect(runAuditedBackstop({ audit, record, work: async () => { throw new Error("rejected key sk-live-abc123"); } })).rejects.toThrow();
    expect(records.get("send-5")?.details.error).toBe("rejected key [redacted]");
  });

  it("the injected value scan and copy decide request and bundle refusals", () => {
    const body = { reason: "Emergency footer fix sk-live-abc", typedHost: "live.example", rows: [{ table: "t", pk: { id: 1 } }] };
    expect(validateBackstopRequest({ body, destinationHost: "live.example" })).toEqual({ error: "looks like a key" });
    const file = (id: string, size: number) => ({ entityType: "raw-file", id, state: { size }, backstop: { mode: "backstop", reason: "Emergency footer fix", sourceActor: "a", destinationHost: "live.example" } }) as unknown as PackedEntity;
    expect(() => readBackstopMetadata({ entities: [file("a.txt", 51 * 1024 * 1024)] })).toThrow(policy.copy.bundleLimit);
    expect(readBackstopMetadata({ entities: [file("a.txt", 1)] })?.gapLabels).toEqual(["folder:a.txt"]);
  });

  it("every refusal carries its exact text and neither validation nor a refused audit setup writes anything", async () => {
    const save = vi.fn(async (_args: { record: BackstopAuditRecord }) => {});
    const work = vi.fn(async () => ({}));
    const row = { table: "p_widgets", pk: { id: "x" } };
    const base = { reason: "Emergency footer fix", typedHost: "live.example", rows: [row], files: [] as string[] };
    const refusals: [unknown, string][] = [
      [null, "Choose items to send."],
      [[row], "Choose items to send."],
      [{ ...base, rows: [], files: [] }, "Choose rows by their complete primary keys and files by their site-relative paths."],
      [{ ...base, rows: [{ table: "t", pk: [] }] }, "Choose rows by their complete primary keys and files by their site-relative paths."],
      [{ ...base, files: [7] }, "Choose rows by their complete primary keys and files by their site-relative paths."],
      [{ ...base, rows: [row, { table: "p_widgets", pk: { id: "x" } }] }, "Choose each item once."],
      [{ ...base, rows: [], files: ["a.html", "a.html"] }, "Choose each item once."],
      [{ ...base, reason: " ".repeat(20) }, "Explain why you need this send in at least 10 characters."],
    ];
    for (const [body, error] of refusals) expect(validateBackstopRequest({ body, destinationHost: "live.example" })).toEqual({ error });
    await expect(runAuditedBackstop({ audit: { ready: async () => false, save } as unknown as BackstopAuditPort, record: {} as BackstopAuditRecord, work }))
      .rejects.toThrow("Send by hand needs its audit storage installed before it can send anything.");
    expect(save).not.toHaveBeenCalled();
    expect(work).not.toHaveBeenCalled();
  });

  it("destination metadata refusals keep their exact text", () => {
    const details = { mode: "backstop", reason: "Emergency footer fix", sourceActor: "a", destinationHost: "live.example" };
    const entity = (id: string, backstop: unknown = details) => ({ entityType: "raw-file", id, state: { size: 1 }, backstop }) as unknown as PackedEntity;
    expect(readBackstopMetadata({ entities: [{ entityType: "post", id: "p", state: {} } as unknown as PackedEntity] })).toBeNull();
    expect(() => readBackstopMetadata({ entities: [entity("a"), { entityType: "post", id: "p", state: {} } as unknown as PackedEntity] })).toThrow("Send by hand cannot include normally published items.");
    expect(() => readBackstopMetadata({ entities: [entity("a"), entity("a")] })).toThrow("Choose each item once.");
    expect(() => readBackstopMetadata({ entities: [entity("a", null)] })).toThrow("This send is missing its reason, destination confirmation or source actor.");
    expect(() => readBackstopMetadata({ entities: [entity("a", { ...details, destinationHost: "bad host/x" })] })).toThrow("This send has an invalid destination address.");
    expect(() => readBackstopMetadata({ entities: [entity("a"), entity("b", { ...details, sourceActor: "b" })] })).toThrow("Every item in this send must have the same audit details.");
    expect(() => readBackstopMetadata({ entities: [entity("a", { ...details, reason: "Emergency sk-live-1" })] })).toThrow("looks like a key");
  });

  it("refuses a duplicate composite row key even when its fields are submitted in another order", () => {
    const first = { table: "widgets", pk: { site: "north", widget: 42 } };
    const duplicate = { table: "widgets", pk: { widget: 42, site: "north" } };
    const other = { table: "widgets", pk: { site: "south", widget: 42 } };
    const body = { reason: "   Emergency footer fix   ", typedHost: "live.example" };
    expect(validateBackstopRequest({ body: { ...body, rows: [first, other] }, destinationHost: "live.example" })).toEqual({
      request: { reason: "Emergency footer fix", typedHost: "live.example", selection: { rows: [first, other], files: [] } },
    });
    expect(validateBackstopRequest({ body: { ...body, rows: [first, other, duplicate] }, destinationHost: "live.example" })).toEqual({ error: "Choose each item once." });
  });

  it("recomputes unique gaps and refuses an attachment missing its byte count", () => {
    const backstop = { mode: "backstop", reason: "Emergency footer fix", sourceActor: "operator", destinationHost: "live.example", gapLabels: ["untrusted-label"] } as const;
    const raw = (entityType: string, id: string, state: Record<string, unknown>): PackedEntity => ({
      entityType, id, state, backstop, schemaVersion: 1, hashVersion: 1, contentHash: id, requiredBlobs: [],
    });
    const rows = [raw("raw-row", "widgets:7", { table: "widgets" }), raw("raw-row", "widgets:9", { table: "widgets" })];
    expect(readBackstopMetadata({ entities: [...rows, raw("raw-file", "snippets/footer.html", { size: 18 })] })).toEqual({
      ...backstop, gapLabels: ["folder:snippets/footer.html", "table:widgets"],
    });
    expect(() => readBackstopMetadata({ entities: [...rows, raw("raw-file", "snippets/footer.html", {})] }))
      .toThrow("Choose at most 200 rows and 50 files totaling at most 50 MB per send.");
  });
  it("refuses every malformed row shape with the selection text", () => {
    const base = { reason: "Emergency footer fix", typedHost: "live.example", files: [] as string[] };
    const malformed: unknown[] = [null, "widgets:7", { table: 7, pk: { id: "x" } }, { table: "widgets" }, { table: "widgets", pk: null }, { table: "widgets", pk: "x" }, { table: "widgets", pk: {} }];
    for (const row of malformed) {
      expect(validateBackstopRequest({ body: { ...base, rows: [row] }, destinationHost: "live.example" }))
        .toEqual({ error: "Choose rows by their complete primary keys and files by their site-relative paths." });
    }
  });

  it("refuses destination metadata whose mode, source actor or destination host is malformed, or whose host is not canonical", () => {
    const details = { mode: "backstop", reason: "Emergency footer fix", sourceActor: "a", destinationHost: "live.example" };
    const entity = (backstop: unknown) => ({ entityType: "raw-file", id: "a", state: { size: 1 }, backstop }) as unknown as PackedEntity;
    const missing = "This send is missing its reason, destination confirmation or source actor.";
    for (const bad of [
      { ...details, mode: "normal" }, { ...details, sourceActor: 7 }, { ...details, sourceActor: "" }, { ...details, sourceActor: "a".repeat(513) },
      { ...details, destinationHost: 7 }, { ...details, destinationHost: "a".repeat(513) },
    ]) expect(() => readBackstopMetadata({ entities: [entity(bad)] })).toThrow(missing);
    expect(readBackstopMetadata({ entities: [entity({ ...details, sourceActor: "a".repeat(512) })] })).toMatchObject({ sourceActor: "a".repeat(512) });
    expect(() => readBackstopMetadata({ entities: [entity({ ...details, destinationHost: "Live.Example" })] })).toThrow("This send has an invalid destination address.");
  });
});
