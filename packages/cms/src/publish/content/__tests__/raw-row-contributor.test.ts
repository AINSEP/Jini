import { BackstopRefusal } from "../backstop-refusal.js";
import { PublishContentApplyRowError } from "../../transfer/index.js";
import { contentHash } from "../content-hash.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MutationActor } from "@jini-ai/core/contracts/events";
import { MissingMutationActorError } from "../../../core/mutation-actor.js";
import { InMemoryChangeSetRepo } from "../../../core/commands/repo.memory.js";
import { createRawRowContributor, rawRowId } from "../raw-row-contributor.js";
import type { RawRowContributorConfig } from "../raw-row-contributor.js";
import type { RawColumn, RawRowPort, RawRowSnapshot, PackedEntity } from "../../transfer/index.js";
import type { PublishContentDeps } from "../type-registry.js";

const COLUMNS: RawColumn[] = [{ name: "id", type: "TEXT", pk: 1, notnull: 0 }, { name: "title", type: "TEXT", pk: 0, notnull: 0 }];
afterEach(() => { vi.restoreAllMocks(); });
const allow: RawRowContributorConfig = {
  policy: { checkRawTable: () => null, checkRawValues: () => null },
  limits: { rows: 2 },
  copy: { tooManyRows: "HOST-COPY: too many rows" },
};

/** An in-memory row port over one table, so the engine's decisions are the only thing under test. */
function memoryRows(initial: Record<string, string>) {
  const store = new Map(Object.entries(initial));
  const snap = (id: string): RawRowSnapshot => ({ table: "widgets", columns: COLUMNS, pk: { id }, values: { id, title: store.get(id)! } });
  const port: RawRowPort = {
    columns: async () => COLUMNS,
    read: async ({ pk }) => (store.has(String(pk.id)) ? snap(String(pk.id)) : null),
    upsert: async ({ values }) => { store.set(String(values.id), String(values.title)); },
    removeCreated: async ({ pk }) => { store.delete(String(pk.id)); },
    transaction: async ({ work }) => work(),
  };
  return { port, store, snap };
}

// The apply port merges the run's trusted actor into the handler deps; `null` drives a handler outside a run.
function setup(config: RawRowContributorConfig, initial: Record<string, string>, selection: string[], mutationActor: MutationActor | null = { id: "u", kind: "user" }) {
  const rows = memoryRows(initial);
  const bound = createRawRowContributor<Record<string, never>>(config);
  const deps: PublishContentDeps<Record<string, never>> = {
    workspaceId: "ws", ports: {}, clock: { nowMs: () => 0 }, idGen: { newId: (() => { let n = 0; return () => `id-${++n}`; })() },
    changeSets: new InMemoryChangeSetRepo(), outbox: { enqueue: async () => {} } as never, authorize: async () => ({ allowed: true, reason: "test" }),
    backstop: { rows: rows.port, inverses: [], coveredTables: ["covered"], coveredRoots: [],
      selection: { rows: selection.map((id) => ({ table: "widgets", pk: { id } })) } },
    ...(mutationActor ? { mutationActor } : {}),
  };
  const handler = bound.contributeRawRowPublish().build(deps);
  const pack = async () => { const out: PackedEntity[] = []; for await (const e of handler.pack()) out.push(e); return out; };
  return { rows, bound, deps, handler, pack };
}

describe("createRawRowContributor", () => {
  it("packs a selected row and reports it as unchanged against live", async () => {
    const f = setup(allow, { a: "one" }, ["a"]);
    const [entity] = await f.pack();
    expect(entity?.id).toBe(rawRowId({ table: "widgets", pk: { id: "a" } }));
    expect((await f.handler.inspect({ id: entity!.id }))?.hash).toBe(entity!.contentHash);
    expect(await f.handler.precheck({ entity: entity! })).toBeNull();
  });

  it("refuses with the message the injected table policy returns, and skips the row", async () => {
    const config = { ...allow, policy: { ...allow.policy, checkRawTable: () => "host table refusal" } };
    const f = setup(config, { a: "one" }, ["a"]);
    expect(await f.pack()).toEqual([]);
    expect((await f.handler.listSkipped!())[0]?.reason).toBe("host table refusal");
  });

  it("scans values through the injected value policy before accepting a row", async () => {
    const f = setup({ ...allow, policy: { ...allow.policy, checkRawValues: ({ values }) => (values.title === "leak" ? "host value refusal" : null) } }, { a: "leak" }, ["a"]);
    expect(await f.pack()).toEqual([]);
    expect((await f.handler.listSkipped!())[0]?.reason).toBe("host value refusal");
  });

  it("throws the injected copy when the selection exceeds the injected row limit", async () => {
    const f = setup(allow, { a: "1", b: "2", c: "3" }, ["a", "b", "c"]);
    await expect(f.pack()).rejects.toThrow("HOST-COPY: too many rows");
    const within = setup({ ...allow, limits: { rows: 3 } }, { a: "1", b: "2", c: "3" }, ["a", "b", "c"]);
    expect(await within.pack()).toHaveLength(3);
  });

  it("applies a changed row, records the inverse, and undo restores it only while live still matches", async () => {
    const f = setup(allow, { a: "old" }, ["a"]);
    const [packed] = await f.pack();
    const incoming = { ...packed!, state: { ...packed!.state, values: { id: "a", title: "new" } } };
    const entity = { ...incoming, contentHash: (await import("../content-hash.js")).contentHash({ entityType: "raw-row", state: incoming.state }) };
    const live = await f.handler.inspect({ id: entity.id });
    await f.handler.apply({ entity, principalId: "u", idempotencyKey: "k", expectedVersion: live!.version } as never);
    expect(f.rows.store.get("a")).toBe("new");
    const inverse = f.deps.backstop!.inverses![0] as { before: RawRowSnapshot | null; afterHash: string };
    expect(await f.bound.undoRawRow({ deps: f.deps, entity, before: inverse.before, afterHash: inverse.afterHash })).toBeNull();
    expect(f.rows.store.get("a")).toBe("old");
    f.rows.store.set("a", "edited-after");
    expect(await f.bound.undoRawRow({ deps: f.deps, entity, before: inverse.before, afterHash: inverse.afterHash })).toContain("changed on live after this send");
  });

  it("records the apply run's trusted actor on the change set (FIX 19 / H2)", async () => {
    const f = setup(allow, { a: "old" }, ["a"], { id: "u", kind: "agent" });
    const [packed] = await f.pack();
    const incoming = { ...packed!, state: { ...packed!.state, values: { id: "a", title: "new" } } };
    const entity = { ...incoming, contentHash: (await import("../content-hash.js")).contentHash({ entityType: "raw-row", state: incoming.state }) };
    await f.handler.apply({ entity, principalId: "u", idempotencyKey: "k", expectedVersion: (await f.handler.inspect({ id: entity.id }))!.version } as never);
    const [changeSet] = await (f.deps.changeSets as InMemoryChangeSetRepo).listByWorkspace({ workspaceId: "ws" });
    expect(changeSet?.actor).toEqual({ id: "u", kind: "agent" });
  });

  it("refuses a send with no trusted actor before the row is written (FIX 19 / H2)", async () => {
    const f = setup(allow, { a: "old" }, ["a"], null);
    const [packed] = await f.pack();
    const incoming = { ...packed!, state: { ...packed!.state, values: { id: "a", title: "new" } } };
    const entity = { ...incoming, contentHash: (await import("../content-hash.js")).contentHash({ entityType: "raw-row", state: incoming.state }) };
    const apply = f.handler.apply({ entity, principalId: "u", idempotencyKey: "k", expectedVersion: (await f.handler.inspect({ id: entity.id }))!.version } as never);
    await expect(apply).rejects.toBeInstanceOf(MissingMutationActorError);
    expect(f.rows.store.get("a")).toBe("old");
    expect(await (f.deps.changeSets as InMemoryChangeSetRepo).listByWorkspace({ workspaceId: "ws" })).toEqual([]);
  });

  it("refuses covered tables on the destination without consulting the host table policy", async () => {
    let asked = 0;
    const f = setup({ ...allow, policy: { ...allow.policy, checkRawTable: () => { asked++; return null; } } }, { a: "1" }, ["a"]);
    const [packed] = await f.pack();
    asked = 0;
    const reason = await f.handler.precheck({ entity: { ...packed!, state: { ...packed!.state, table: "Covered" } } });
    expect(reason).toBe("Table 'Covered' already publishes normally; use Overwrite live in normal publishing.");
    expect(asked).toBe(0);
  });
});

it.each([
  { title: 1.25, expected: null, name: "finite real" },
  { title: null, expected: null, name: "SQL NULL" },
  { title: Number.POSITIVE_INFINITY, expected: "The raw row must contain a valid value for every column.", name: "infinite value" },
  { title: Number.MAX_SAFE_INTEGER + 1, expected: "The raw row must contain a valid value for every column.", name: "unsafe integer" },
  { title: { blobBase64: "YQ==" }, expected: null, name: "valid base64 BLOB" },
  { title: { blobBase64: "YQ==" , extra: "bad" }, expected: "The raw row must contain a valid value for every column.", name: "BLOB with extra fields" },
  { title: { blobBase64: "%%%=" }, expected: "The raw row must contain a valid value for every column.", name: "invalid base64 BLOB" },
])("validates a $name against the live row contract", async ({ title, expected }) => {
  const f = setup(allow, { a: "old" }, ["a"]);
  const [packed] = await f.pack();
  const state = { ...packed!.state, values: { id: "a", title } };
  // Non-finite numbers cannot be hashed as JSON identities. This case must fail before the hash read.
  const incoming = { ...packed!, state, contentHash: Number.isFinite(title) || typeof title !== "number"
    ? contentHash({ entityType: "raw-row", state }) : packed!.contentHash };
  expect(await f.handler.precheck({ entity: incoming })).toBe(expected);
  expect(f.rows.store.get("a")).toBe("old");
});

it("preserves specific policy refusals from row reads but propagates other failures", async () => {
  const f = setup(allow, { a: "old" }, ["a"]);
  const [entity] = await f.pack();
  const refusal = new BackstopRefusal({ message: "The table is currently restricted." });
  const fault = new Error("storage driver disappeared");
  f.rows.port.columns = vi.fn<RawRowPort["columns"]>().mockRejectedValueOnce(refusal).mockRejectedValueOnce(fault);
  expect(await f.handler.precheck({ entity: entity! })).toBe("The table is currently restricted.");
  await expect(f.handler.precheck({ entity: entity! })).rejects.toBe(fault);
  f.rows.port.read = vi.fn<RawRowPort["read"]>().mockRejectedValueOnce(refusal).mockRejectedValueOnce(fault);
  expect(await f.pack()).toEqual([]);
  expect(await f.handler.listSkipped?.()).toEqual([{ entityType: "raw-row", id: entity!.id, label: entity!.id,
    reason: "The table is currently restricted." }]);
  await expect(f.pack()).rejects.toBe(fault);
});

it("refuses a row changed after checking and never overwrites the newer live value", async () => {
  const f = setup(allow, { a: "old" }, ["a"]);
  const [entity] = await f.pack();
  const checked = await f.handler.inspect({ id: entity!.id });
  f.rows.store.set("a", "newer live edit");
  await expect(f.handler.apply({ entity: entity!, expectedVersion: checked!.version, principalId: "u", idempotencyKey: "stale" }))
    .rejects.toThrow(new PublishContentApplyRowError({ rowOutcome: "conflict", message: "This row changed on live after it was checked." }));
  expect(f.rows.store.get("a")).toBe("newer live edit");
  expect(f.deps.backstop?.inverses).toEqual([]);
});

it("undoing a newly created row removes only that key", async () => {
  const source = setup(allow, { a: "incoming" }, ["a"]);
  const [entity] = await source.pack();
  const destination = setup(allow, { b: "keep me" }, []);
  expect(destination.rows.store.has("a")).toBe(false);
  await destination.handler.apply({ entity: entity!, expectedVersion: undefined, principalId: "u", idempotencyKey: "new-row" });
  expect(destination.rows.store.get("a")).toBe("incoming");
  expect(await destination.bound.undoRawRow({ deps: destination.deps, entity: entity!, before: null, afterHash: entity!.contentHash })).toBeNull();
  expect([...destination.rows.store]).toEqual([["b", "keep me"]]);
});

/** Packing uses the real contributor; destination writes use its independent memory port. */
async function stagedRow({ initial = { a: "old" } }: { initial?: Record<string, string> }) {
  const source = setup(allow, { a: "incoming" }, ["a"]);
  const [entity] = await source.pack();
  if (!entity) throw new Error("source row was not packed");
  const f = setup(allow, initial, []);
  const deps = { ...f.deps, backstop: { ...f.deps.backstop! } };
  const handler = f.bound.contributeRawRowPublish().build(deps);
  return { ...f, deps, handler, entity };
}

it.each([
  "widgets", ':{}', 'widgets:{', 'widgets:null', 'widgets:[]', 'widgets:1', 'widgets:{}',
  'widgets:{"id":null}', 'widgets:{"id":true}', 'widgets:{"id":{}}',
  'widgets:{"id":1e400}', 'widgets:{"id":9007199254740992}',
])("does not read a row for invalid address %s", async id => {
  const f = setup(allow, { a: "old" }, []);
  const read = vi.spyOn(f.rows.port, "read");
  expect(await f.handler.inspect({ id })).toBeNull();
  expect(read).not.toHaveBeenCalled();
});

it("accepts a finite fractional primary key and passes the exact decoded address to the row port", async () => {
  const f = setup(allow, {}, []);
  const snapshot: RawRowSnapshot = { table: "widgets", columns: COLUMNS, pk: { id: 1.25 }, values: { id: 1.25, title: "Fractional" } };
  const read = vi.fn<RawRowPort["read"]>(async () => snapshot);
  f.rows.port.read = read;
  const id = 'widgets:{"id":1.25}';
  const inspected = await f.handler.inspect({ id });
  expect(inspected).toMatchObject({ hashVersion: 1 });
  expect(read).toHaveBeenCalledExactlyOnceWith({ table: "widgets", pk: { id: 1.25 } });
});

it.each([
  { name: "missing table", patch: { table: null }, reason: "The raw row has no valid table name." },
  { name: "null values", patch: { values: null }, reason: "The raw row has no valid column values." },
  { name: "array values", patch: { values: [] }, reason: "The raw row has no valid column values." },
  { name: "scalar values", patch: { values: "no" }, reason: "The raw row has no valid column values." },
  { name: "non-array columns", patch: { columns: {} }, reason: "The raw row has no valid column shape." },
  { name: "null column", patch: { columns: [null] }, reason: "The raw row has no valid column shape." },
  { name: "invalid column name", patch: { columns: [{ ...COLUMNS[0], name: 7 }] }, reason: "The raw row has no valid column shape." },
  { name: "invalid column type", patch: { columns: [{ ...COLUMNS[0], type: null }] }, reason: "The raw row has no valid column shape." },
  { name: "fractional pk rank", patch: { columns: [{ ...COLUMNS[0], pk: 1.5 }] }, reason: "The raw row has no valid column shape." },
  { name: "fractional notnull", patch: { columns: [{ ...COLUMNS[0], notnull: 0.5 }] }, reason: "The raw row has no valid column shape." },
])("rejects $name before looking up the live schema", async ({ patch, reason }) => {
  const f = await stagedRow({});
  const columns = vi.spyOn(f.rows.port, "columns");
  expect(await f.handler.precheck({ entity: { ...f.entity, state: { ...f.entity.state, ...patch } } })).toBe(reason);
  expect(columns).not.toHaveBeenCalled();
  expect([...f.rows.store]).toEqual([["a", "old"]]);
});

it.each([
  { name: "missing value", patch: { values: { id: "a" } }, reason: "The raw row must contain a valid value for every column." },
  { name: "boolean value", patch: { values: { id: "a", title: true } }, reason: "The raw row must contain a valid value for every column." },
  { name: "non-string blob", patch: { values: { id: "a", title: { blobBase64: 1 } } }, reason: "The raw row must contain a valid value for every column." },
  { name: "null primary key", patch: { pk: null }, reason: "Choose a row by its complete primary key." },
  { name: "array primary key", patch: { pk: [] }, reason: "Choose a row by its complete primary key." },
  { name: "different primary key", patch: { pk: { id: "b" } }, reason: "The raw row's primary key does not match its address." },
  { name: "different primary value", patch: { values: { id: "b", title: "incoming" } }, reason: "Choose a row by its complete primary key." },
])("rejects $name without modifying a stored row", async ({ patch, reason }) => {
  const f = await stagedRow({});
  expect(await f.handler.precheck({ entity: { ...f.entity, state: { ...f.entity.state, ...patch } } })).toBe(reason);
  expect([...f.rows.store]).toEqual([["a", "old"]]);
});

it.each(["missing schema", "changed schema"] as const)("refuses a %s without touching rows", async scenario => {
  const f = await stagedRow({});
  f.rows.port.columns = async () => scenario === "missing schema" ? null : [{ ...COLUMNS[0]!, type: "INTEGER" }, COLUMNS[1]!];
  expect(await f.handler.precheck({ entity: f.entity })).toBe("Live's 'widgets' has a different shape; update live first.");
  expect([...f.rows.store]).toEqual([["a", "old"]]);
});

it.each(["no primary columns", "incomplete composite key", "different workspace"] as const)("requires the destination's full key and workspace: %s", async scenario => {
  const f = await stagedRow({});
  const extra = { name: "workspace_id", type: "TEXT", pk: scenario === "incomplete composite key" ? 2 : 0, notnull: 1 };
  const columns = scenario === "no primary columns" ? COLUMNS.map(c => ({ ...c, pk: 0 })) : [...COLUMNS, extra];
  f.rows.port.columns = async () => columns;
  const values = scenario === "no primary columns" ? { id: "a", title: "incoming" } : { id: "a", title: "incoming", workspace_id: "other-workspace" };
  const state = { ...f.entity.state, columns, values };
  const entity = { ...f.entity, state, contentHash: contentHash({ entityType: "raw-row", state }) };
  expect(await f.handler.precheck({ entity })).toBe(scenario === "different workspace" ? "This row belongs to a different workspace." : "Choose a row by its complete primary key.");
  expect([...f.rows.store]).toEqual([["a", "old"]]);
});

it("rejects an address for a different table and a changed content hash", async () => {
  const f = await stagedRow({});
  expect(await f.handler.precheck({ entity: { ...f.entity, id: 'other:{"id":"a"}' } }))
    .toBe("The raw row's primary key does not match its address.");
  expect(await f.handler.precheck({ entity: { ...f.entity, contentHash: "forged" } }))
    .toBe("The raw row does not match its checked content hash.");
  expect(await f.handler.precheck({ entity: { ...f.entity, id: "invalid-address" } }))
    .toBe("The raw row's primary key does not match its address.");
});

it("honors table policy for both actual values and declared columns", async () => {
  const f = await stagedRow({});
  const config = { ...allow, policy: { ...allow.policy,
    checkRawTable: ({ columns }: { columns: readonly string[] }) => columns.includes("private") ? "Private columns cannot be sent." : null } };
  const handler = createRawRowContributor<Record<string, never>>(config).contributeRawRowPublish().build(f.deps);
  expect(await handler.precheck({ entity: { ...f.entity, state: { ...f.entity.state, values: { id: "a", private: "secret" } } } }))
    .toBe("Private columns cannot be sent.");
  expect(await handler.precheck({ entity: { ...f.entity, state: { ...f.entity.state, columns: [...COLUMNS, { name: "private", type: "TEXT", pk: 0, notnull: 0 }] } } }))
    .toBe("Private columns cannot be sent.");
});

it("reports missing rows as skips and resets that list after the row appears", async () => {
  const f = setup(allow, {}, ["a"]);
  expect(await f.pack()).toEqual([]);
  expect(await f.handler.listSkipped!()).toEqual([{ entityType: "raw-row", id: 'widgets:{"id":"a"}', label: 'widgets:{"id":"a"}', reason: "The selected row no longer exists." }]);
  f.rows.store.set("a", "arrived");
  expect((await f.pack()).map(entity => entity.id)).toEqual(['widgets:{"id":"a"}']);
  expect(await f.handler.listSkipped!()).toEqual([]);
});

it("an unwired handler packs nothing, inspects nothing and refuses writes and undo", async () => {
  const f = await stagedRow({});
  const { backstop: _backstop, ...deps } = f.deps;
  const handler = f.bound.contributeRawRowPublish().build(deps);
  const packed: PackedEntity[] = [];
  for await (const item of handler.pack()) packed.push(item);
  expect(packed).toEqual([]);
  expect(await handler.inspect({ id: f.entity.id })).toBeNull();
  expect(await handler.precheck({ entity: f.entity })).toBe("Send by hand is not available on this destination.");
  await expect(handler.apply({ entity: f.entity, expectedVersion: undefined, principalId: "u", idempotencyKey: "unwired" }))
    .rejects.toThrow(new PublishContentApplyRowError({ rowOutcome: "blocked", message: "Send by hand is not available on this destination." }));
  expect(await f.bound.undoRawRow({ deps, entity: f.entity, before: null, afterHash: f.entity.contentHash }))
    .toBe("Send by hand is not available on this destination.");
});

it.each(["changeSets", "authorize", "outbox"] as const)("refuses a missing raw-row gateway %s before writing", async missing => {
  const f = await stagedRow({ initial: {} });
  delete f.deps[missing];
  await expect(f.handler.apply({ entity: f.entity, expectedVersion: undefined, principalId: "u", idempotencyKey: "unwired" }))
    .rejects.toThrow("The raw row command gateway is not wired.");
  expect([...f.rows.store]).toEqual([]);
});

it("rechecks the live schema inside the transaction before any row write", async () => {
  const f = await stagedRow({ initial: {} });
  f.rows.port.transaction = async ({ work }) => {
    f.rows.port.columns = async () => null;
    return work();
  };
  await expect(f.handler.apply({ entity: f.entity, expectedVersion: undefined, principalId: "u", idempotencyKey: "schema-race" }))
    .rejects.toThrow(new PublishContentApplyRowError({ rowOutcome: "blocked", message: "Live's 'widgets' has a different shape; update live first." }));
  expect([...f.rows.store]).toEqual([]);
  expect(f.deps.backstop.inverses).toEqual([]);
});

it.each(["created", "deleted"] as const)("does not overwrite a row %s after planning", async scenario => {
  const f = await stagedRow({ initial: scenario === "created" ? { a: "intervening" } : {} });
  await expect(f.handler.apply({ entity: f.entity, expectedVersion: scenario === "created" ? undefined : 1, principalId: "u", idempotencyKey: "occ-race" }))
    .rejects.toThrow(new PublishContentApplyRowError({ rowOutcome: "conflict", message: "This row changed on live after it was checked." }));
  expect([...f.rows.store]).toEqual(scenario === "created" ? [["a", "intervening"]] : []);
});

it.each(["existing", "created"] as const)("compensates an %s row when change-set persistence fails", async scenario => {
  const f = await stagedRow({ initial: scenario === "existing" ? { a: "old" } : {} });
  const expectedVersion = (await f.handler.inspect({ id: f.entity.id }))?.version;
  const fault = new Error("audit storage full");
  const insert = vi.spyOn(f.deps.changeSets!, "insert").mockImplementation(async () => {
    expect(f.rows.store.get("a")).toBe("incoming");
    throw fault;
  });
  try {
    await expect(f.handler.apply({ entity: f.entity, expectedVersion, principalId: "u", idempotencyKey: "audit-failure" })).rejects.toBe(fault);
    expect([...f.rows.store]).toEqual(scenario === "existing" ? [["a", "old"]] : []);
    expect(f.deps.backstop.inverses).toEqual([]);
  } finally { insert.mockRestore(); }
});

it("refuses undo when either incoming content or the saved inverse violates policy", async () => {
  const f = await stagedRow({ initial: { a: "incoming" } });
  const cfg = { ...allow, policy: { ...allow.policy, checkRawValues: ({ values }: { values: Readonly<Record<string, unknown>> }) =>
    values.title === "private" ? "Private row values cannot be sent." : null } };
  const bound = createRawRowContributor<Record<string, never>>(cfg);
  const before = { table: "widgets", columns: COLUMNS, pk: { id: "a" }, values: { id: "a", title: "private" } };
  expect(await bound.undoRawRow({ deps: f.deps, entity: f.entity, before, afterHash: f.entity.contentHash })).toBe("Private row values cannot be sent.");
  expect(await bound.undoRawRow({ deps: f.deps, entity: { ...f.entity, contentHash: "forged" }, before: null, afterHash: f.entity.contentHash }))
    .toBe("The raw row does not match its checked content hash.");
  expect([...f.rows.store]).toEqual([["a", "incoming"]]);
});

it("inspect refuses a covered table and a row whose live columns the host has restricted", async () => {
  const f = setup({ ...allow, policy: { ...allow.policy,
    checkRawTable: ({ columns }) => columns.includes("title") ? "Restricted title." : null } }, { a: "old" }, []);
  expect(await f.handler.inspect({ id: 'covered:{"id":"a"}' })).toBeNull();
  expect(await f.handler.inspect({ id: 'widgets:{"id":"a"}' })).toBeNull();
  expect(await f.handler.inspect({ id: 'widgets:{"id":"missing"}' })).toBeNull();
});

it("blocks covered selections before reading rows and handles an omitted selection", async () => {
  const f = setup(allow, { a: "old" }, []);
  const read = vi.spyOn(f.rows.port, "read");
  const handler = f.bound.contributeRawRowPublish().build({ ...f.deps, backstop: { ...f.deps.backstop!,
    selection: { rows: [{ table: "Covered", pk: { id: "a" } }] } } });
  const packed: PackedEntity[] = [];
  for await (const item of handler.pack()) packed.push(item);
  expect(packed).toEqual([]);
  expect(await handler.listSkipped!()).toEqual([{ entityType: "raw-row", id: 'Covered:{"id":"a"}', label: 'Covered:{"id":"a"}',
    reason: "Table 'Covered' already publishes normally; use Overwrite live in normal publishing." }]);
  const backstop = { ...f.deps.backstop! };
  delete backstop.selection;
  const noSelection = f.bound.contributeRawRowPublish().build({ ...f.deps, backstop });
  for await (const item of noSelection.pack()) packed.push(item);
  expect(packed).toEqual([]);
  expect(read).not.toHaveBeenCalled();
});

it("allows a row with a matching workspace and refuses undo after that row disappears", async () => {
  const f = await stagedRow({ initial: { b: "unrelated" } });
  const columns = [...COLUMNS, { name: "workspace_id", type: "TEXT", pk: 0, notnull: 1 }];
  f.rows.port.columns = async () => columns;
  const state = { ...f.entity.state, columns, values: { id: "a", title: "incoming", workspace_id: "ws" } };
  const entity = { ...f.entity, state, contentHash: contentHash({ entityType: "raw-row", state }) };
  expect(await f.handler.precheck({ entity })).toBeNull();
  expect(await f.bound.undoRawRow({ deps: f.deps, entity, before: null, afterHash: entity.contentHash }))
    .toBe(`Row '${entity.id}' changed on live after this send; it was left alone.`);
  expect([...f.rows.store]).toEqual([["b", "unrelated"]]);
});
