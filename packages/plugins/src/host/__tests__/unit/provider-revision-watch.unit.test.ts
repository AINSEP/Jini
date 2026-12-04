import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { watchProviderRevisions } from '../../provider-revision-watch.js';

const pluginIdOf = ({ keyId }: { keyId: string }) => /^plugin-state:([a-z0-9-]+):provider\.config$/.exec(keyId)?.[1];

test("one scheduled metadata read notices revision, attachment and detach changes and stops after close", async () => {
  const key = "plugin-state:analytics-example:provider.config";
  let rows = [{ id: key, revision: 1, attached_at: "first" }];
  let check!: () => Promise<void>; let cancelled = 0; const applied: string[] = [];
  const stop = watchProviderRevisions({ read: async () => rows, pluginIdOf, reapply: async ({ pluginId }) => { applied.push(pluginId); return "now"; } }, {
    schedule: ({ run, intervalMs }) => { assert.equal(intervalMs, 30_000); check = run; return () => { cancelled++; }; },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(applied, ["analytics-example"]);
  await check(); assert.equal(applied.length, 1);
  rows = [{ id: key, revision: 2, attached_at: "first" }];
  await check(); assert.equal(applied.length, 2);
  rows = [{ id: key, revision: 2, attached_at: "reattached" }];
  await check(); assert.equal(applied.length, 3);
  rows = []; await check(); assert.equal(applied.length, 4);
  stop(); await check(); assert.equal(applied.length, 4); assert.equal(cancelled, 1);
});

test("site revisions apply without a project store, and identical ids in both stores remain observable", async () => {
  const id = "plugin-state:analytics-example:provider.config";
  let site = [{ id, revision: 1 }];
  let project: { id: string; revision: number; attached_at: string }[] = [];
  let check!: () => Promise<void>;
  const applied: string[] = [];
  const stop = watchProviderRevisions({ read: async () => project, pluginIdOf,
    reapply: async ({ pluginId }) => { applied.push(pluginId); return "now"; },
  }, { readSite: async () => site, schedule: ({ run }) => { check = run; return () => {}; } });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(applied, ["analytics-example"]);
  site = [{ id, revision: 2 }]; await check();
  assert.equal(applied.length, 2);
  project = [{ id, revision: 1, attached_at: "attached" }]; await check();
  assert.equal(applied.length, 3);
  site = [{ id, revision: 3 }]; await check();
  assert.equal(applied.length, 4, "a project sibling cannot mask the site's changed revision");
  project = [{ id, revision: 2, attached_at: "attached" }]; await check();
  assert.equal(applied.length, 5);
  site = []; await check(); assert.equal(applied.length, 6);
  stop();
});

test("without an injected schedule the watcher polls every 30 s on a real interval and stops polling on close", async () => {
  vi.useFakeTimers();
  try {
    let reads = 0;
    const stop = watchProviderRevisions({ read: async () => { reads += 1; return []; }, pluginIdOf, reapply: async () => "now" });
    await vi.advanceTimersByTimeAsync(0);
    assert.equal(reads, 1, "the first check runs immediately");
    await vi.advanceTimersByTimeAsync(29_999);
    assert.equal(reads, 1);
    await vi.advanceTimersByTimeAsync(1);
    assert.equal(reads, 2, "then once per 30 s interval");
    stop();
    await vi.advanceTimersByTimeAsync(90_000);
    assert.equal(reads, 2, "close clears the interval");
  } finally { vi.useRealTimers(); }
});

test("rows that belong to no plugin are ignored, and a failed read keeps polling against the last good snapshot", async () => {
  const key = "plugin-state:analytics-example:provider.config";
  let rows = [{ id: "unrelated:key", revision: 1, attached_at: "a" }, { id: key, revision: 1, attached_at: "a" }];
  let failing = false;
  let check!: () => Promise<void>;
  const applied: string[] = [];
  const stop = watchProviderRevisions({
    read: async () => { if (failing) throw new Error("store offline"); return rows; },
    pluginIdOf, reapply: async ({ pluginId }) => { applied.push(pluginId); return "now"; },
  }, { schedule: ({ run }) => { check = run; return () => {}; } });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(applied, ["analytics-example"]);
  // Only the unrelated row changes: nothing is reapplied.
  rows = [{ id: "unrelated:key", revision: 9, attached_at: "b" }, { id: key, revision: 1, attached_at: "a" }];
  await check(); assert.deepEqual(applied, ["analytics-example"]);
  failing = true;
  await check(); assert.deepEqual(applied, ["analytics-example"], "a failed read reapplies nothing and does not reject");
  // Recovery compares against the snapshot before the failure: an unchanged revision is not reapplied...
  failing = false;
  await check(); assert.deepEqual(applied, ["analytics-example"]);
  // ...and the loop is still alive (not stuck in `running`) for a real change.
  rows = [{ id: key, revision: 2, attached_at: "a" }];
  await check(); assert.deepEqual(applied, ["analytics-example", "analytics-example"]);
  stop();
});

test("reports each read outage once and starts a new incident after recovery", async () => {
  const fault = new Error("store offline");
  const record = vi.fn<ErrorReporter["record"]>(() => ({ errorId: "ERR-AAAA-BBBB-CCCC-0001" }));
  let failing = true;
  let check!: () => Promise<void>;
  const stop = watchProviderRevisions({ read: async () => { if (failing) throw fault; return []; }, pluginIdOf, reapply: async () => "now" },
    { reporter: { record }, schedule: ({ run }) => { check = run; return () => {}; } });
  try {
    await new Promise(resolve => setImmediate(resolve));
    await check();
    assert.deepEqual(record.mock.calls, [[{ error: fault, step: "Read provider revisions", operation: "plugin.provider-revision" }]]);
    failing = false;
    await check();
    failing = true;
    await check();
    assert.equal(record.mock.calls.length, 2);
  } finally { stop(); }
});

test.each([false, true])("reports a failing plugin once while applying its healthy sibling exactly once (returned failure: %s)", async returnedFailure => {
  const fault = new Error("apply unavailable");
  const record = vi.fn<ErrorReporter["record"]>(() => ({ errorId: "ERR-AAAA-BBBB-CCCC-0001" }));
  const rows = ["bad", "healthy"].map(name => ({
    id: `plugin-state:${name}:provider.config`, revision: 1, attached_at: "first",
  }));
  const attempts: string[] = [];
  let check!: () => Promise<void>;
  let failing = true;
  const stop = watchProviderRevisions({
    read: async () => rows, pluginIdOf,
    reapply: async ({ pluginId }) => {
      attempts.push(pluginId);
      if (pluginId !== "bad" || !failing) return "now";
      if (returnedFailure) return { appliesAt: "failed", reason: "private-provider-canary", action: "Retry setup." };
      throw fault;
    },
  }, { reporter: { record }, schedule: ({ run }) => { check = run; return () => {}; } });
  try {
    await new Promise(resolve => setImmediate(resolve));
    await check();
    assert.deepEqual(attempts, ["bad", "healthy", "bad"]);
    if (returnedFailure) assert.equal(record.mock.calls[0]?.[0].error instanceof Error, true);
    const error = returnedFailure ? new Error("Provider configuration could not be activated.") : fault;
    assert.deepEqual(record.mock.calls, [[{ error, step: "Reapply provider configuration", operation: "plugin.provider-revision" },
      { attributes: { "plugin.id": "bad" } }]]);
    failing = false;
    await check();
    await check();
    assert.deepEqual(attempts, ["bad", "healthy", "bad", "bad"]);
  } finally { stop(); }
});
