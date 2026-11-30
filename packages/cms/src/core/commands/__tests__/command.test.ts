import { describe, expect, expectTypeOf, test } from "vitest";
import { InMemoryChangeSetRepo } from "../repo.memory.js";
import type { NewChangeSetRecord, AttributedDomainEvent, DomainEvent, OutboxPort, ChangeSetItemRecord, ChangeSetRecord, ChangeSetRepoPort } from "@jini-ai/core/contracts/events";
import {
  DuplicateCommandError,
  ForbiddenError,
  executeCommand,
} from "../command.js";
import {
  type AuthorizeFn,
  type CommandEnvelope,
  type CommandMutation,
  type ExecuteCommandDeps,
} from "@jini-ai/core/contracts/events";

type InsertCall = {
  required: { record: ChangeSetRecord; items: ChangeSetItemRecord[] };
  optional: { event?: DomainEvent | undefined } | undefined;
};

const WINNER: ChangeSetRecord = { id: "winner", workspaceId: "ws-1", status: "applied", summary: "Prior", createdAt: "t0" };

test('change-set history sorts newest first and excludes other workspaces regardless of insertion order', async () => {
  const early = { ...WINNER, id: 'early', createdAt: '2026-11-01T00:00:00Z' };
  const middle = { ...WINNER, id: 'middle', createdAt: '2026-11-02T00:00:00Z' };
  const late = { ...WINNER, id: 'late', createdAt: '2026-11-03T00:00:00Z' };
  const repo = new InMemoryChangeSetRepo([middle, { ...late, id: 'foreign', workspaceId: 'ws-2' }, early, late]);
  expect(await repo.listByWorkspace({ workspaceId: 'ws-1' })).toEqual([late, middle, early]);
  expect(await repo.listByWorkspace({ workspaceId: 'absent' })).toEqual([]);
});

function harness(overrides: { insertError?: unknown; replayed?: ChangeSetRecord | null; winner?: ChangeSetRecord | null } = {}) {
  let nextId = 0;
  let executions = 0;
  let rollbacks = 0;
  let idempotencyQueries = 0;
  const inserts: InsertCall[] = [];
  const changeSets: ChangeSetRepoPort = {
    insert: async (required, optional) => {
      if ("insertError" in overrides) throw overrides.insertError;
      inserts.push({ required, optional });
    },
    findById: async () => null,
    findByIdempotencyKey: async () => {
      idempotencyQueries++;
      return idempotencyQueries === 1 ? overrides.replayed ?? null : overrides.winner ?? null;
    },
    listByWorkspace: async () => [],
    save: async () => {},
  };
  const deps: ExecuteCommandDeps = {
    clock: { nowMs: () => Date.parse("2026-10-02T00:00:00.000Z") },
    idGen: { newId: () => `id-${nextId++}` },
    changeSets,
  };
  const mutation: CommandMutation<{ version: number }> = {
    entityType: "entry",
    entityId: "entity-1",
    operation: "update",
    captureInverse: async () => ({ value: "before" }),
    execute: async () => {
      executions++;
      return { version: 7 };
    },
    rollback: async () => {
      rollbacks++;
    },
  };
  const command: CommandEnvelope = { workspaceId: "ws-1", actor: { id: "actor-1", kind: "user" }, summary: "Update" };
  return {
    deps,
    mutation,
    command,
    inserts,
    executions: () => executions,
    rollbacks: () => rollbacks,
    idempotencyQueries: () => idempotencyQueries,
  };
}

function fakeOutbox(): OutboxPort {
  return {
    enqueue: async () => {},
    claimPending: async () => [],
    markDelivered: async () => {},
    markFailed: async () => {},
  };
}

const PARTIAL_WIRING =
  "executeCommand: command.permission and deps.authorize must be supplied together " +
  "— partial wiring would silently skip or misapply authorization";

describe("executeCommand authorization", () => {
  test("refuses a permission without an authorize gate before running the mutation", async () => {
    const h = harness();
    await expect(executeCommand({ ...h, command: { ...h.command, permission: "content.write" } })).rejects.toThrow(PARTIAL_WIRING);
    expect(h.executions()).toBe(0);
  });

  test("refuses an authorize gate without a permission before running the mutation", async () => {
    const h = harness();
    const authorize: AuthorizeFn = async () => ({ allowed: true, reason: "granted" });
    await expect(executeCommand({ ...h, deps: { ...h.deps, authorize } })).rejects.toThrow(PARTIAL_WIRING);
    expect(h.executions()).toBe(0);
  });

  test("asks authorize about the actor, permission, workspace and target entity", async () => {
    const h = harness();
    const asked: Array<Parameters<AuthorizeFn>[0]> = [];
    const authorize: AuthorizeFn = async (params) => {
      asked.push(params);
      return { allowed: true, reason: "granted" };
    };
    await executeCommand({ ...h, deps: { ...h.deps, authorize }, command: { ...h.command, permission: "content.write" } });
    expect(asked).toEqual([
      { principalId: "actor-1", permission: "content.write", workspaceId: "ws-1", entityType: "entry", entityId: "entity-1" },
    ]);
    expect(h.executions()).toBe(1);
  });

  test("a denied caller gets ForbiddenError naming the principal, permission and reason", async () => {
    const h = harness();
    const authorize: AuthorizeFn = async () => ({ allowed: false, reason: "no_grant" });
    const run = executeCommand({ ...h, deps: { ...h.deps, authorize }, command: { ...h.command, permission: "content.write" } });
    await expect(run).rejects.toBeInstanceOf(ForbiddenError);
    await expect(run).rejects.toMatchObject({
      message: "principal 'actor-1' is not authorized for 'content.write' (no_grant)",
      permission: "content.write",
      reason: "no_grant",
    });
    expect(h.executions()).toBe(0);
  });

  test("a denied caller replaying a used idempotency key never learns about the prior change set", async () => {
    const h = harness({ replayed: WINNER });
    const authorize: AuthorizeFn = async () => ({ allowed: false, reason: "no_grant" });
    await expect(
      executeCommand({ ...h, deps: { ...h.deps, authorize }, command: { ...h.command, permission: "p", idempotencyKey: "key" } })
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(h.idempotencyQueries()).toBe(0);
  });
});

describe("executeCommand idempotency pre-check", () => {
  test("a replayed idempotency key throws DuplicateCommandError with the prior change set and skips the mutation", async () => {
    const h = harness({ replayed: WINNER });
    const run = executeCommand({ ...h, command: { ...h.command, idempotencyKey: "key" } });
    await expect(run).rejects.toBeInstanceOf(DuplicateCommandError);
    await expect(run).rejects.toMatchObject({
      message: "command with idempotency key 'key' was already executed",
      changeSetId: "winner",
    });
    expect(h.executions()).toBe(0);
    expect(h.inserts).toEqual([]);
  });

  test("a command without an idempotency key never queries for a replay", async () => {
    const h = harness();
    await executeCommand(h);
    expect(h.idempotencyQueries()).toBe(0);
  });
});

describe("executeCommand change-set record", () => {
  test("records one applied single-item change set built from the envelope and mutation", async () => {
    const h = harness();
    const done = await executeCommand({ ...h, command: { ...h.command, idempotencyKey: "key", intentRef: "msg-1" } });
    expect(done).toEqual({ result: { version: 7 }, changeSetId: "id-0" });
    expect(h.inserts).toEqual([
      {
        required: {
          record: {
            id: "id-0",
            workspaceId: "ws-1",
            actorId: "actor-1",
            actor: { id: "actor-1", kind: "user" },
            status: "applied",
            summary: "Update",
            idempotencyKey: "key",
            intentRef: "msg-1",
            createdAt: "2026-10-02T00:00:00.000Z",
            appliedAt: "2026-10-02T00:00:00.000Z",
          },
          items: [
            {
              id: "id-2",
              changeSetId: "id-0",
              entityType: "entry",
              entityId: "entity-1",
              operation: "update",
              inversePayload: { value: "before" },
              entityVersionAtApply: undefined,
              position: 0,
            },
          ],
        },
        optional: { event: undefined },
      },
    ]);
  });

  test("passes the change-set.applied event to insert when an outbox is wired", async () => {
    const h = harness();
    await executeCommand({ ...h, deps: { ...h.deps, outbox: fakeOutbox() } });
    expect(h.inserts[0]!.optional).toEqual({
      event: {
        id: "id-1",
        name: "change-set.applied",
        occurredAt: "2026-10-02T00:00:00.000Z",
        aggregateId: "id-0",
        workspaceId: "ws-1",
        actorId: "actor-1",
        actor: { id: "actor-1", kind: "user" },
        changeSetId: "id-0",
        payload: { changeSetId: "id-0", entityType: "entry", entityId: "entity-1" },
      },
    });
  });

  test("one agent command records the same actor in its change set and applied event", async () => {
    const h = harness();
    const agent = { id: "agent-7", kind: "agent", onBehalfOfId: "user-3" } as const;
    await executeCommand({ ...h, command: { ...h.command, actor: agent }, deps: { ...h.deps, outbox: fakeOutbox() } });
    const { record } = h.inserts[0]!.required;
    const event = h.inserts[0]!.optional?.event;
    expect(record.actor).toStrictEqual({ id: "agent-7", kind: "agent" });
    expect(event?.actor).toStrictEqual(record.actor);
    expect([record.actorId, event?.actorId]).toEqual(["agent-7", "agent-7"]);
  });

  test("a null inverse is recorded as an absent inverse payload", async () => {
    const h = harness();
    h.mutation.captureInverse = async () => null;
    await executeCommand(h);
    expect(h.inserts[0]!.required.items[0]!.inversePayload).toBeUndefined();
  });

  test("a null captured entity version is recorded as an absent version", async () => {
    const h = harness();
    h.mutation.captureEntityVersion = () => null;
    await executeCommand(h);
    expect(h.inserts[0]!.required.items[0]!.entityVersionAtApply).toBeUndefined();
  });
});

describe("executeCommand insert failures", () => {
  test("a unique conflict on a command without an idempotency key rethrows the raw error", async () => {
    const insertError = Object.assign(new Error("unique"), { code: "SQLITE_CONSTRAINT_UNIQUE" });
    const h = harness({ insertError });
    await expect(executeCommand(h)).rejects.toBe(insertError);
    expect(h.rollbacks()).toBe(1);
    expect(h.idempotencyQueries()).toBe(0);
  });

  test("a unique conflict whose winner cannot be found rethrows the raw error", async () => {
    const insertError = Object.assign(new Error("unique"), { code: "SQLITE_CONSTRAINT_UNIQUE" });
    const h = harness({ insertError, winner: null });
    await expect(executeCommand({ ...h, command: { ...h.command, idempotencyKey: "key" } })).rejects.toBe(insertError);
    expect(h.idempotencyQueries()).toBe(2);
  });

  test("an insert error with a different code is not treated as a duplicate", async () => {
    const insertError = Object.assign(new Error("busy"), { code: "SQLITE_BUSY" });
    const h = harness({ insertError, winner: WINNER });
    await expect(executeCommand({ ...h, command: { ...h.command, idempotencyKey: "key" } })).rejects.toBe(insertError);
    expect(h.idempotencyQueries()).toBe(1);
  });

  test("a thrown non-object insert failure is rethrown unchanged", async () => {
    const h = harness({ insertError: "disk full", winner: WINNER });
    await expect(executeCommand({ ...h, command: { ...h.command, idempotencyKey: "key" } })).rejects.toBe("disk full");
    expect(h.idempotencyQueries()).toBe(1);
  });

  test("a thrown null insert failure is rethrown unchanged", async () => {
    const h = harness({ insertError: null, winner: WINNER });
    await expect(executeCommand({ ...h, command: { ...h.command, idempotencyKey: "key" } })).rejects.toBeNull();
    expect(h.idempotencyQueries()).toBe(1);
  });
});

test("one command persists one actor on both atomic records", async () => {
  const h = harness();
  const actor = { id: 'actor-1', kind: 'agent' } as const;
  await executeCommand({ ...h, deps: { ...h.deps, outbox: fakeOutbox() }, command: { ...h.command, actor } });
  expect(h.inserts).toHaveLength(1);
  expect(h.inserts[0]?.required.record.actor).toEqual(actor);
  expect(h.inserts[0]?.required.record.actorId).toBe(actor.id);
  expect(h.inserts[0]?.optional?.event?.actor).toEqual(actor);
  expect(h.inserts[0]?.optional?.event?.actorId).toBe(actor.id);
  expectTypeOf<ChangeSetRecord>().not.toMatchTypeOf<NewChangeSetRecord>();
  expectTypeOf<ChangeSetRecord>().not.toMatchTypeOf<Parameters<ChangeSetRepoPort["insert"]>[0]["record"]>();
  expectTypeOf<DomainEvent>().not.toMatchTypeOf<AttributedDomainEvent>();
});

test("the memory change-set ledger preserves workspace-local idempotency and forwards only the supplied event", async () => {
  const events: DomainEvent[] = [];
  const changeSets = new InMemoryChangeSetRepo([], [], { ...fakeOutbox(), enqueue: async (event) => { events.push(event); } });
  const primary: NewChangeSetRecord = {
    id: "manual-1", workspaceId: "ws-a", idempotencyKey: "same-retry", status: "applied",
    actor: { id: "editor", kind: "user" }, actorId: "editor", summary: "Review draft", createdAt: "2026-11-26T12:00:00.000Z",
  };
  const secondary = { ...primary, id: "manual-2", workspaceId: "ws-b" };
  const event: AttributedDomainEvent = {
    id: "event-1", name: "change-set.applied", occurredAt: primary.createdAt, aggregateId: "manual-1",
    workspaceId: "ws-a", actorId: "editor", actor: { id: "editor", kind: "user" }, changeSetId: "manual-1",
    payload: { changeSetId: "manual-1" },
  };
  await changeSets.insert({ record: primary, items: [] }, { event });
  await changeSets.insert({ record: secondary, items: [] });
  expect(await changeSets.findByIdempotencyKey({ workspaceId: "ws-b", idempotencyKey: "same-retry" })).toEqual(secondary);
  expect(await changeSets.findByIdempotencyKey({ workspaceId: "ws-a", idempotencyKey: "absent" })).toBeNull();
  expect(await changeSets.findByIdempotencyKey({ workspaceId: "ws-missing", idempotencyKey: "same-retry" })).toBeNull();
  expect(events).toEqual([event]);

  const withoutOutbox = new InMemoryChangeSetRepo();
  await withoutOutbox.insert({ record: primary, items: [] }, { event });
  expect(await withoutOutbox.findById({ workspaceId: "ws-a", id: "manual-1" })).toEqual({ changeSet: primary, items: [] });
});
