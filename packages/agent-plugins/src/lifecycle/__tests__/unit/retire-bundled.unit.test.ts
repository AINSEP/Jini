import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "../legacy-test.js";

import { forceRemove } from "../fixtures/force-remove.js";
import { readAgentPluginActivations, recordBundledAgentPluginIfAbsent, setAgentPluginActivation } from "../test-support.js";
import { ACTIVATIONS_FILENAME } from "../../activation.js";
import { readBundledAgentPluginDigests, recordBundledAgentPluginDigests, removeBundledAgentPluginDigest } from "../test-support.js";
import { BUNDLED_DIGESTS_FILENAME } from "../../bundled-digests.js";
import { installAgentPlugin } from "../test-support.js";
import { resolveAgentPluginLayout } from "../test-support.js";

import { listInstalledPlugins } from "../test-support.js";

import { RETIRED_BUNDLED_AGENT_PLUGINS, retireBundledAgentPlugins } from "../test-support.js";

import { seedBundledAgentPlugins } from "../test-support.js";

import { uninstallAgentPlugin } from "../test-support.js";
import { AgentPluginNotUninstallableError } from "../../uninstall.js";
import type { AgentPluginArchiveEntry, AgentPluginArchiveReaderPort } from "@jini-ai/core/contracts/site/agent-plugins-lifecycle";

/**
 * @file `retireBundledAgentPlugins()` — the boot migration that removes `old-integration` (merged
 * into `deploy`, 2026-09-29) from a workspace and keeps its users' capability on.
 *
 * Every test builds the real on-disk shape a workspace has after earlier boots: packages installed
 * through `installAgentPlugin`, records written by the seeder's own `recordBundledAgentPluginIfAbsent`
 * (or an operator's `setAgentPluginActivation`), and the seeder's own digest ledger.
 */

const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";
const RETIRED = "old-integration";
const SUCCESSOR = "new-integration";

function reader(entries: readonly AgentPluginArchiveEntry[]): AgentPluginArchiveReaderPort {
  return {
    async *entries() {
      yield* entries;
    },
  };
}

function fileEntry(entryPath: string, content: string): AgentPluginArchiveEntry {
  const bytes = Buffer.from(content, "utf8");
  return {
    kind: "file",
    entryPath,
    declaredSize: bytes.byteLength,
    executable: false,
    async *openReadStream() {
      yield bytes;
    },
  } as AgentPluginArchiveEntry;
}

async function freshLayout() {
  const cwd = await mkdtemp(path.join(tmpdir(), "host-agent-plugin-retire-test-"));
  const layout = resolveAgentPluginLayout({ cwd, env: {} });
  return { cwd, layout, workspaceLayout: layout.forWorkspace({ workspaceId: WORKSPACE_ID }) };
}

async function installPackage(layout: ReturnType<typeof resolveAgentPluginLayout>, pluginId: string, archiveLabel: string) {
  const manifest = JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: pluginId, version: "1.0.0" });
  const archive = new Uint8Array(Buffer.from(archiveLabel));
  return installAgentPlugin({
    archive,
    expectedSha256: createHash("sha256").update(archive).digest("hex"),
    archiveReader: reader([fileEntry("plugin.json", manifest), fileEntry(`skills/${pluginId}/SKILL.md`, `# ${pluginId}\n`)]),
    layout,
    workspaceId: WORKSPACE_ID,
  });
}

/** The state a workspace is in after booting a build that still shipped `old-integration`: both
 *  bundled packages installed, both seeded (fly disabled, deploy enabled), both in the ledger. */
async function seedPreRetirementWorkspace(layout: ReturnType<typeof resolveAgentPluginLayout>, workspaceRoot: string) {
  const fly = await installPackage(layout, RETIRED, "archive-fly");
  const deploy = await installPackage(layout, SUCCESSOR, "archive-deploy");
  await recordBundledAgentPluginIfAbsent({ workspaceRoot, pluginId: RETIRED });
  await recordBundledAgentPluginIfAbsent({ workspaceRoot, pluginId: SUCCESSOR }, { enabled: true });
  await recordBundledAgentPluginDigests({
    workspaceRoot,
    seeded: [
      { pluginId: RETIRED, archiveDigest: fly.archiveDigest },
      { pluginId: SUCCESSOR, archiveDigest: deploy.archiveDigest },
    ],
  });
  return { fly, deploy };
}

/** A successor the way a successful seed leaves it: installed, and its digest in the ledger. */
async function seedSuccessor(layout: ReturnType<typeof resolveAgentPluginLayout>, workspaceRoot: string, pluginId = SUCCESSOR) {
  const installed = await installPackage(layout, pluginId, `archive-${pluginId}`);
  await recordBundledAgentPluginDigests({ workspaceRoot, seeded: [{ pluginId, archiveDigest: installed.archiveDigest }] });
  return installed;
}

async function installedIds(workspaceRoot: string): Promise<string[]> {
  return (await listInstalledPlugins(workspaceRoot)).map((plugin) => plugin.pluginId).sort();
}

test("the retirement map sends old-integration to deploy", () => {
  assert.equal(RETIRED_BUNDLED_AGENT_PLUGINS.get(RETIRED), SUCCESSOR);
});

test("an ENABLED old-integration: its package, record and ledger entry go; deploy stays enabled", async () => {
  const { cwd, layout, workspaceLayout } = await freshLayout();
  try {
    const { fly, deploy } = await seedPreRetirementWorkspace(layout, workspaceLayout.root);
    await setAgentPluginActivation({ workspaceRoot: workspaceLayout.root, pluginId: RETIRED, enabled: true, actor: "test:operator" });

    const outcomes = await retireBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID });

    assert.deepEqual(outcomes, [
      {
        pluginId: RETIRED,
        successorId: SUCCESSOR,
        status: "retired",
        removedDigests: [fly.archiveDigest],
        activationRemoved: true,
        ledgerEntryRemoved: true,
        successor: "already-enabled",
      },
    ]);
    assert.deepEqual(await installedIds(workspaceLayout.root), [SUCCESSOR]);

    const activations = await readAgentPluginActivations(workspaceLayout.root);
    assert.equal(Object.hasOwn(activations.plugins, RETIRED), false, "the retired plugin's record is deleted, not tombstoned");
    assert.equal(activations.plugins[SUCCESSOR]?.enabled, true);

    const ledger = await readBundledAgentPluginDigests(workspaceLayout.root);
    assert.equal(ledger.has(RETIRED), false);
    assert.equal(ledger.get(SUCCESSOR), deploy.archiveDigest, "the successor's ledger entry is untouched");
  } finally {
    await forceRemove(cwd);
  }
});

test("an enabled old-integration switches on deploy's untouched disabled seed record, as the retirement actor", async () => {
  const { cwd, layout, workspaceLayout } = await freshLayout();
  try {
    await installPackage(layout, RETIRED, "archive-fly");
    await seedSuccessor(layout, workspaceLayout.root);
    await setAgentPluginActivation({ workspaceRoot: workspaceLayout.root, pluginId: RETIRED, enabled: true, actor: "test:operator" }, { origin: "bundled" });
    // The seeder's own disabled record, never touched by an operator.
    await recordBundledAgentPluginIfAbsent({ workspaceRoot: workspaceLayout.root, pluginId: SUCCESSOR });

    const [outcome] = await retireBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID });

    assert.equal(outcome?.status, "retired");
    assert.equal(outcome?.status === "retired" && outcome.successor, "enabled");
    const record = (await readAgentPluginActivations(workspaceLayout.root)).plugins[SUCCESSOR];
    assert.equal(record?.enabled, true);
    assert.equal(record?.origin, "bundled");
    assert.equal(record?.updatedBy, "system:retire-old-integration");
  } finally {
    await forceRemove(cwd);
  }
});

test("an enabled old-integration with NO deploy record creates deploy's record enabled", async () => {
  const { cwd, layout, workspaceLayout } = await freshLayout();
  try {
    await installPackage(layout, RETIRED, "archive-fly");
    await seedSuccessor(layout, workspaceLayout.root);
    await setAgentPluginActivation({ workspaceRoot: workspaceLayout.root, pluginId: RETIRED, enabled: true, actor: "test:operator" }, { origin: "bundled" });

    const [outcome] = await retireBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID });

    assert.equal(outcome?.status === "retired" && outcome.successor, "enabled");
    assert.equal((await readAgentPluginActivations(workspaceLayout.root)).plugins[SUCCESSOR]?.enabled, true);
  } finally {
    await forceRemove(cwd);
  }
});

test("an operator-DISABLED deploy stays off and is reported, while old-integration is still removed", async () => {
  const { cwd, layout, workspaceLayout } = await freshLayout();
  try {
    await seedPreRetirementWorkspace(layout, workspaceLayout.root);
    await setAgentPluginActivation({ workspaceRoot: workspaceLayout.root, pluginId: RETIRED, enabled: true, actor: "test:operator" });
    await setAgentPluginActivation({ workspaceRoot: workspaceLayout.root, pluginId: SUCCESSOR, enabled: false, actor: "test:operator" });

    const [outcome] = await retireBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID });

    assert.equal(outcome?.status, "retired");
    assert.equal(outcome?.status === "retired" && outcome.successor, "left-disabled-by-operator");

    const activations = await readAgentPluginActivations(workspaceLayout.root);
    assert.equal(activations.plugins[SUCCESSOR]?.enabled, false, "an operator's decision is never overridden");
    assert.equal(activations.plugins[SUCCESSOR]?.updatedBy, "test:operator");
    assert.equal(Object.hasOwn(activations.plugins, RETIRED), false);
    assert.deepEqual(await installedIds(workspaceLayout.root), [SUCCESSOR]);
  } finally {
    await forceRemove(cwd);
  }
});

test("a DISABLED old-integration is removed without touching deploy", async () => {
  const { cwd, layout, workspaceLayout } = await freshLayout();
  try {
    await seedPreRetirementWorkspace(layout, workspaceLayout.root);
    await setAgentPluginActivation({ workspaceRoot: workspaceLayout.root, pluginId: SUCCESSOR, enabled: false, actor: "test:operator" });
    const deployBefore = (await readAgentPluginActivations(workspaceLayout.root)).plugins[SUCCESSOR];

    const [outcome] = await retireBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID });

    assert.equal(outcome?.status === "retired" && outcome.successor, "not-needed");
    assert.deepEqual((await readAgentPluginActivations(workspaceLayout.root)).plugins[SUCCESSOR], deployBefore);
    assert.deepEqual(await installedIds(workspaceLayout.root), [SUCCESSOR]);
  } finally {
    await forceRemove(cwd);
  }
});

test("a second run is a no-op: 'absent', and neither state file is rewritten", async () => {
  const { cwd, layout, workspaceLayout } = await freshLayout();
  try {
    await seedPreRetirementWorkspace(layout, workspaceLayout.root);
    await setAgentPluginActivation({ workspaceRoot: workspaceLayout.root, pluginId: RETIRED, enabled: true, actor: "test:operator" });
    await retireBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID });

    const activationsBytes = await readFile(path.join(workspaceLayout.root, ACTIVATIONS_FILENAME), "utf8");
    const ledgerBytes = await readFile(path.join(workspaceLayout.root, BUNDLED_DIGESTS_FILENAME), "utf8");

    const second = await retireBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID });

    assert.deepEqual(second, [{ pluginId: RETIRED, successorId: SUCCESSOR, status: "absent" }]);
    assert.equal(await readFile(path.join(workspaceLayout.root, ACTIVATIONS_FILENAME), "utf8"), activationsBytes);
    assert.equal(await readFile(path.join(workspaceLayout.root, BUNDLED_DIGESTS_FILENAME), "utf8"), ledgerBytes);
  } finally {
    await forceRemove(cwd);
  }
});

test("a workspace that never had old-integration: 'absent', and no state file is created", async () => {
  const { cwd, layout, workspaceLayout } = await freshLayout();
  try {
    const outcomes = await retireBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID });

    assert.deepEqual(outcomes, [{ pluginId: RETIRED, successorId: SUCCESSOR, status: "absent" }]);
    await assert.rejects(() => access(path.join(workspaceLayout.root, ACTIVATIONS_FILENAME)));
    await assert.rejects(() => access(path.join(workspaceLayout.root, BUNDLED_DIGESTS_FILENAME)));
  } finally {
    await forceRemove(cwd);
  }
});

test("a record with no package left is deleted directly", async () => {
  const { cwd, layout, workspaceLayout } = await freshLayout();
  try {
    await seedSuccessor(layout, workspaceLayout.root);
    await recordBundledAgentPluginIfAbsent({ workspaceRoot: workspaceLayout.root, pluginId: RETIRED });

    const [outcome] = await retireBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID });

    assert.deepEqual(outcome, {
      pluginId: RETIRED,
      successorId: SUCCESSOR,
      status: "retired",
      removedDigests: [],
      activationRemoved: true,
      ledgerEntryRemoved: false,
      successor: "not-needed",
    });
    assert.equal(Object.hasOwn((await readAgentPluginActivations(workspaceLayout.root)).plugins, RETIRED), false);
  } finally {
    await forceRemove(cwd);
  }
});

test("a leftover ledger entry alone is dropped, and every other entry keeps its own bytes", async () => {
  const { cwd, layout, workspaceLayout } = await freshLayout();
  try {
    const ledgerPath = path.join(workspaceLayout.root, BUNDLED_DIGESTS_FILENAME);
    await mkdir(workspaceLayout.root, { recursive: true });
    const deployEntry = { archiveDigest: "b".repeat(64), seededAt: "2026-01-01T00:00:00.000Z" };
    await writeFile(
      ledgerPath,
      JSON.stringify({ schemaVersion: 1, plugins: { [RETIRED]: { archiveDigest: "a".repeat(64), seededAt: "2026-01-01T00:00:00.000Z" }, [SUCCESSOR]: deployEntry } }),
      "utf8",
    );

    const [outcome] = await retireBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID });

    assert.equal(outcome?.status === "retired" && outcome.ledgerEntryRemoved, true);
    const written = JSON.parse(await readFile(ledgerPath, "utf8")) as { plugins: Record<string, unknown> };
    assert.deepEqual(written.plugins, { [SUCCESSOR]: deployEntry }, "the successor's seededAt is preserved, not restamped");
  } finally {
    await forceRemove(cwd);
  }
});

test("removeBundledAgentPluginDigest writes nothing for a missing or malformed ledger", async () => {
  const { cwd, workspaceLayout } = await freshLayout();
  try {
    assert.equal(await removeBundledAgentPluginDigest({ workspaceRoot: workspaceLayout.root, pluginId: RETIRED }), false);

    await mkdir(workspaceLayout.root, { recursive: true });
    const ledgerPath = path.join(workspaceLayout.root, BUNDLED_DIGESTS_FILENAME);
    await writeFile(ledgerPath, "{not json", "utf8");
    assert.equal(await removeBundledAgentPluginDigest({ workspaceRoot: workspaceLayout.root, pluginId: RETIRED }), false);
    assert.equal(await readFile(ledgerPath, "utf8"), "{not json");
  } finally {
    await forceRemove(cwd);
  }
});

test("a MALFORMED old-integration record fails the retirement and changes nothing", async () => {
  const { cwd, layout, workspaceLayout } = await freshLayout();
  try {
    await installPackage(layout, RETIRED, "archive-fly");
    await mkdir(workspaceLayout.root, { recursive: true });
    const activationsPath = path.join(workspaceLayout.root, ACTIVATIONS_FILENAME);
    const raw = JSON.stringify({ schemaVersion: 1, plugins: { [RETIRED]: "bundled" } });
    await writeFile(activationsPath, raw, "utf8");

    const [outcome] = await retireBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID });

    assert.equal(outcome?.status, "failed");
    assert.match(outcome?.status === "failed" ? outcome.reason : "", /cannot tell whether 'old-integration' was enabled/);
    assert.equal(await readFile(activationsPath, "utf8"), raw);
    assert.deepEqual(await installedIds(workspaceLayout.root), [RETIRED]);
  } finally {
    await forceRemove(cwd);
  }
});

test("uninstallAgentPlugin's retiredBundled option skips only the bundled refusal", async () => {
  const { cwd, layout, workspaceLayout } = await freshLayout();
  try {
    const installed = await installPackage(layout, RETIRED, "archive-fly");
    await recordBundledAgentPluginIfAbsent({ workspaceRoot: workspaceLayout.root, pluginId: RETIRED });
    const request = { layout, workspaceId: WORKSPACE_ID, pluginId: RETIRED };

    await assert.rejects(() => uninstallAgentPlugin(request), AgentPluginNotUninstallableError);

    const result = await uninstallAgentPlugin(request, { retiredBundled: true });
    assert.deepEqual(result.removedDigests, [installed.archiveDigest]);
    assert.deepEqual(await installedIds(workspaceLayout.root), []);
  } finally {
    await forceRemove(cwd);
  }
});

test("seedBundledAgentPlugins never seeds a retired id from a stale source directory, and reports retirements", async () => {
  const { cwd, layout, workspaceLayout } = await freshLayout();
  const bundledRoot = await mkdtemp(path.join(tmpdir(), "host-retire-bundled-source-"));
  try {
    const staleDir = path.join(bundledRoot, RETIRED);
    await mkdir(path.join(staleDir, "skills", RETIRED), { recursive: true });
    await writeFile(
      path.join(staleDir, "plugin.json"),
      JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: RETIRED, version: "1.0.0" }),
      "utf8",
    );
    await writeFile(path.join(staleDir, "skills", RETIRED, "SKILL.md"), `# ${RETIRED}\n`, "utf8");

    const result = await seedBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID, sourceRoot: bundledRoot });

    assert.deepEqual(result.outcomes, []);
    assert.deepEqual(result.retirements, [{ pluginId: RETIRED, successorId: SUCCESSOR, status: "absent" }]);
    assert.deepEqual(await installedIds(workspaceLayout.root), []);
  } finally {
    await forceRemove(cwd);
    await forceRemove(bundledRoot);
  }
});

async function writeBundledSource(dir: string, pluginId: string, manifest?: string) {
  await mkdir(path.join(dir, "skills", pluginId), { recursive: true });
  await writeFile(
    path.join(dir, "plugin.json"),
    manifest ?? JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: pluginId, version: "1.0.0" }),
    "utf8",
  );
  await writeFile(path.join(dir, "skills", pluginId, "SKILL.md"), `# ${pluginId}\n`, "utf8");
}

test("R6: a successor whose seed FAILED keeps the retired plugin; the boot that seeds it retires; the next is a no-op", async () => {
  const { cwd, layout, workspaceLayout } = await freshLayout();
  const bundledRoot = await mkdtemp(path.join(tmpdir(), "host-retire-bundled-source-"));
  try {
    const legacy = await installPackage(layout, RETIRED, "archive-fly");
    await setAgentPluginActivation({ workspaceRoot: workspaceLayout.root, pluginId: RETIRED, enabled: true, actor: "test:operator" }, { origin: "bundled" });
    await writeBundledSource(path.join(bundledRoot, SUCCESSOR), SUCCESSOR, "{");

    const failedBoot = await seedBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID, sourceRoot: bundledRoot });

    assert.equal(failedBoot.outcomes[0]?.status, "failed");
    const [kept] = failedBoot.retirements;
    assert.equal(kept?.status, "failed");
    assert.match(kept?.status === "failed" ? kept.reason : "", /'old-integration' is kept until every successor is usable: successor 'new-integration' has never been seeded/);
    assert.deepEqual(await installedIds(workspaceLayout.root), [RETIRED], "the retired plugin's bytes stay");
    const activations = await readAgentPluginActivations(workspaceLayout.root);
    assert.equal(activations.plugins[RETIRED]?.enabled, true, "the operator's enabled record stays");
    assert.equal(Object.hasOwn(activations.plugins, SUCCESSOR), false, "no successor switch without successor code");

    await writeBundledSource(path.join(bundledRoot, SUCCESSOR), SUCCESSOR);
    const fixedBoot = await seedBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID, sourceRoot: bundledRoot });

    assert.equal(fixedBoot.outcomes[0]?.status, "seeded");
    const [retired] = fixedBoot.retirements;
    assert.equal(retired?.status, "retired");
    assert.deepEqual(retired?.status === "retired" && retired.removedDigests, [legacy.archiveDigest]);
    assert.deepEqual(await installedIds(workspaceLayout.root), [SUCCESSOR]);
    assert.equal((await readAgentPluginActivations(workspaceLayout.root)).plugins[SUCCESSOR]?.enabled, true);

    const nextBoot = await seedBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID, sourceRoot: bundledRoot });
    assert.deepEqual(nextBoot.retirements, [{ pluginId: RETIRED, successorId: SUCCESSOR, status: "absent" }]);
  } finally {
    await forceRemove(cwd);
    await forceRemove(bundledRoot);
  }
});

test("R6: a successor installed at a digest the ledger does not record (not the build's seed) keeps the retired plugin", async () => {
  const { cwd, layout, workspaceLayout } = await freshLayout();
  try {
    await installPackage(layout, RETIRED, "archive-fly");
    await installPackage(layout, SUCCESSOR, "archive-operator-copy");
    await recordBundledAgentPluginDigests({ workspaceRoot: workspaceLayout.root, seeded: [{ pluginId: SUCCESSOR, archiveDigest: "c".repeat(64) }] });

    const [outcome] = await retireBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID });

    assert.equal(outcome?.status, "failed");
    assert.match(outcome?.status === "failed" ? outcome.reason : "", /successor 'new-integration' is not installed at its seeded digest/);
    assert.deepEqual(await installedIds(workspaceLayout.root), [RETIRED, SUCCESSOR].sort());
  } finally {
    await forceRemove(cwd);
  }
});

test("R6: a plugin split across several successors is kept while ANY of them is unusable, and retired once all are", async () => {
  const { cwd, layout, workspaceLayout } = await freshLayout();
  const THIRD = "third-integration";
  const retired = new Map([[RETIRED, [SUCCESSOR, THIRD]]]);
  try {
    await installPackage(layout, RETIRED, "archive-fly");
    await setAgentPluginActivation({ workspaceRoot: workspaceLayout.root, pluginId: RETIRED, enabled: true, actor: "test:operator" }, { origin: "bundled" });
    await seedSuccessor(layout, workspaceLayout.root);

    const [partial] = await retireBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID }, { retired });

    assert.deepEqual(partial, {
      pluginId: RETIRED,
      successorId: SUCCESSOR,
      successorIds: [SUCCESSOR, THIRD],
      status: "failed",
      reason: "'old-integration' is kept until every successor is usable: successor 'third-integration' has never been seeded into this workspace",
    });
    assert.deepEqual(await installedIds(workspaceLayout.root), [RETIRED, SUCCESSOR].sort());
    assert.equal(Object.hasOwn((await readAgentPluginActivations(workspaceLayout.root)).plugins, SUCCESSOR), false, "no successor is switched while the split is incomplete");

    await seedSuccessor(layout, workspaceLayout.root, THIRD);
    await setAgentPluginActivation({ workspaceRoot: workspaceLayout.root, pluginId: THIRD, enabled: false, actor: "test:operator" });

    const [done] = await retireBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID }, { retired });

    assert.equal(done?.status, "retired");
    assert.equal(done?.status === "retired" && done.successor, "enabled");
    assert.deepEqual(done?.status === "retired" && done.successors, { [SUCCESSOR]: "enabled", [THIRD]: "left-disabled-by-operator" });
    assert.deepEqual(await installedIds(workspaceLayout.root), [SUCCESSOR, THIRD].sort());

    const [again] = await retireBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID }, { retired });
    assert.deepEqual(again, { pluginId: RETIRED, successorId: SUCCESSOR, successorIds: [SUCCESSOR, THIRD], status: "absent" });
  } finally {
    await forceRemove(cwd);
  }
});

test("an empty successor list retires the plugin with no successor to switch on", async () => {
  const { cwd, layout, workspaceLayout } = await freshLayout();
  try {
    const fly = await installPackage(layout, RETIRED, "archive-fly");

    const outcomes = await retireBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID }, { retired: new Map([[RETIRED, []]]) });

    assert.deepEqual(outcomes, [{
      pluginId: RETIRED, successorId: "", successorIds: [], status: "retired", removedDigests: [fly.archiveDigest],
      activationRemoved: false, ledgerEntryRemoved: false, successor: "not-needed", successors: {},
    }]);
  } finally {
    await forceRemove(cwd);
  }
});

test("a split plugin with only a leftover ledger entry reports an empty successors map", async () => {
  const { cwd, layout, workspaceLayout } = await freshLayout();
  try {
    await mkdir(workspaceLayout.root, { recursive: true });
    await recordBundledAgentPluginDigests({ workspaceRoot: workspaceLayout.root, seeded: [{ pluginId: RETIRED, archiveDigest: "a".repeat(64) }] });

    const outcomes = await retireBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID }, { retired: new Map([[RETIRED, [SUCCESSOR, "other"]]]) });

    assert.deepEqual(outcomes, [{
      pluginId: RETIRED, successorId: SUCCESSOR, successorIds: [SUCCESSOR, "other"], status: "retired", removedDigests: [],
      activationRemoved: false, ledgerEntryRemoved: true, successor: "not-needed", successors: {},
    }]);
  } finally {
    await forceRemove(cwd);
  }
});

test("the injected clock stamps the successor record the retirement writes", async () => {
  const { cwd, layout, workspaceLayout } = await freshLayout();
  try {
    await installPackage(layout, RETIRED, "archive-fly");
    await seedSuccessor(layout, workspaceLayout.root);

    await retireBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID }, { now: () => new Date("2026-01-02T03:04:05.000Z") });

    assert.equal((await readAgentPluginActivations(workspaceLayout.root)).plugins[SUCCESSOR]?.updatedAt, "2026-01-02T03:04:05.000Z");
  } finally {
    await forceRemove(cwd);
  }
});

test("a step that throws an Error is reported as that id's failed outcome", async () => {
  const { cwd, layout, workspaceLayout } = await freshLayout();
  try {
    await installPackage(layout, RETIRED, "archive-fly");
    await seedSuccessor(layout, workspaceLayout.root);

    const outcomes = await retireBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID }, { now: () => { throw new Error("clock unavailable"); } });

    assert.deepEqual(outcomes, [{ pluginId: RETIRED, successorId: SUCCESSOR, status: "failed", reason: "Error" }]);
  } finally {
    await forceRemove(cwd);
  }
});

test("a step that throws a non-Error is reported by its type", async () => {
  const { cwd, layout, workspaceLayout } = await freshLayout();
  try {
    await installPackage(layout, RETIRED, "archive-fly");
    await seedSuccessor(layout, workspaceLayout.root);

    const outcomes = await retireBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID }, { now: () => { throw "clock gone"; } });

    assert.deepEqual(outcomes, [{ pluginId: RETIRED, successorId: SUCCESSOR, status: "failed", reason: "string" }]);
  } finally {
    await forceRemove(cwd);
  }
});

test("a step that throws a secret-bearing Error is reported by its class only", async () => {
  const { cwd, layout, workspaceLayout } = await freshLayout();
  try {
    await installPackage(layout, RETIRED, "archive-fly");
    await seedSuccessor(layout, workspaceLayout.root);
    const outcomes = await retireBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID }, { now: () => { throw new Error("boom api_key=SECRETSECRETSECRETSECRET"); } });
    assert.deepEqual(outcomes, [{ pluginId: RETIRED, successorId: SUCCESSOR, status: "failed", reason: "Error" }]);
    assert.doesNotMatch(JSON.stringify(outcomes), /boom|SECRETSECRET|retire-bundled\.unit/);
  } finally {
    await forceRemove(cwd);
  }
});

test("an operator's off decision follows a rename and survives another boot", async () => {
  const { cwd, layout, workspaceLayout } = await freshLayout();
  try {
    const workspaceRoot = workspaceLayout.root;
    const sourceRoot = path.join(cwd, "bundled-source");
    await installPackage(layout, RETIRED, "archive-fly");
    await setAgentPluginActivation({ workspaceRoot, pluginId: RETIRED, enabled: false, actor: "test:operator" }, { origin: "bundled" });
    await writeBundledSource(path.join(sourceRoot, SUCCESSOR), SUCCESSOR);

    const first = await seedBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID, sourceRoot });
    const [outcome] = first.retirements;
    assert.equal(outcome?.status === "retired" && outcome.successor, "disabled-by-retirement");
    const activations = await readAgentPluginActivations(workspaceRoot);
    assert.equal(Object.hasOwn(activations.plugins, RETIRED), false);
    assert.equal(activations.plugins[SUCCESSOR]?.enabled, false);

    const second = await seedBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID, sourceRoot });
    assert.deepEqual(second.retirements, [{ pluginId: RETIRED, successorId: SUCCESSOR, status: "absent" }]);
    assert.deepEqual(await readAgentPluginActivations(workspaceRoot), activations);
  } finally {
    await forceRemove(cwd);
  }
});

test("a legacy system off does not change a successor's default", async () => {
  const { cwd, layout, workspaceLayout } = await freshLayout();
  try {
    await seedPreRetirementWorkspace(layout, workspaceLayout.root);
    const before = (await readAgentPluginActivations(workspaceLayout.root)).plugins[SUCCESSOR];
    assert.equal(before?.enabled, true);

    const [outcome] = await retireBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID });

    assert.equal(outcome?.status === "retired" && outcome.successor, "not-needed");
    assert.deepEqual((await readAgentPluginActivations(workspaceLayout.root)).plugins[SUCCESSOR], before);
  } finally {
    await forceRemove(cwd);
  }
});

test("a split preserves both explicit choices and carries off to each default successor", async () => {
  const { cwd, layout, workspaceLayout } = await freshLayout();
  const workspaceRoot = workspaceLayout.root;
  const successors = [SUCCESSOR, "default-two", "operator-on", "operator-off"];
  try {
    await seedPreRetirementWorkspace(layout, workspaceRoot);
    await setAgentPluginActivation({ workspaceRoot, pluginId: RETIRED, enabled: false, actor: "test:operator" });
    for (const pluginId of successors.slice(1)) {
      await seedSuccessor(layout, workspaceRoot, pluginId);
      await recordBundledAgentPluginIfAbsent({ workspaceRoot, pluginId }, { enabled: true });
    }
    await setAgentPluginActivation({ workspaceRoot, pluginId: "operator-on", enabled: true, actor: "test:other-operator" });
    await setAgentPluginActivation({ workspaceRoot, pluginId: "operator-off", enabled: false, actor: "test:other-operator" });
    const before = (await readAgentPluginActivations(workspaceRoot)).plugins;

    const [outcome] = await retireBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID }, { retired: new Map([[RETIRED, successors]]) });

    assert.deepEqual(outcome?.status === "retired" && outcome.successors, {
      [SUCCESSOR]: "disabled-by-retirement",
      "default-two": "disabled-by-retirement",
      "operator-on": "not-needed",
      "operator-off": "not-needed",
    });
    const after = (await readAgentPluginActivations(workspaceRoot)).plugins;
    assert.equal(after[SUCCESSOR]?.enabled, false);
    assert.equal(after["default-two"]?.enabled, false);
    assert.deepEqual(after["operator-on"], before["operator-on"]);
    assert.deepEqual(after["operator-off"], before["operator-off"]);
  } finally {
    await forceRemove(cwd);
  }
});

for (const activeFirst of [false, true]) {
  test(`an active predecessor keeps its shared successor on (active first: ${activeFirst})`, async () => {
    const { cwd, layout, workspaceLayout } = await freshLayout();
    const workspaceRoot = workspaceLayout.root;
    const active = "active-predecessor";
    try {
      await seedPreRetirementWorkspace(layout, workspaceRoot);
      await installPackage(layout, active, "archive-active");
      await setAgentPluginActivation({ workspaceRoot, pluginId: RETIRED, enabled: false, actor: "test:operator" });
      const predecessors = activeFirst ? [active, RETIRED] : [RETIRED, active];
      const retired = new Map(predecessors.map((pluginId) => [pluginId, SUCCESSOR]));

      const outcomes = await retireBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID }, { retired });

      assert.deepEqual(outcomes.map((outcome) => [outcome.pluginId, outcome.status]), predecessors.map((pluginId) => [pluginId, "retired"]));
      const offOutcome = outcomes.find((outcome) => outcome.pluginId === RETIRED);
      assert.equal(offOutcome?.status === "retired" && offOutcome.successor, "not-needed");
      assert.equal((await readAgentPluginActivations(workspaceRoot)).plugins[SUCCESSOR]?.enabled, true);
    } finally {
      await forceRemove(cwd);
    }
  });
}

test("a failed split keeps the retired decision and retries only the remaining successor write", async () => {
  const { cwd, layout, workspaceLayout } = await freshLayout();
  const workspaceRoot = workspaceLayout.root;
  const other = "other-successor";
  const retired = new Map([[RETIRED, [SUCCESSOR, other]]]);
  try {
    await seedPreRetirementWorkspace(layout, workspaceRoot);
    await seedSuccessor(layout, workspaceRoot, other);
    await recordBundledAgentPluginIfAbsent({ workspaceRoot, pluginId: other }, { enabled: true });
    await setAgentPluginActivation({ workspaceRoot, pluginId: RETIRED, enabled: false, actor: "test:operator" });
    let writes = 0;
    const [failed] = await retireBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID }, {
      retired,
      now: () => {
        writes += 1;
        if (writes === 2) throw new Error("interrupted write");
        return new Date("2026-01-02T03:04:05Z");
      },
    });

    assert.equal(failed?.status, "failed");
    const partial = (await readAgentPluginActivations(workspaceRoot)).plugins;
    assert.equal(partial[RETIRED]?.enabled, false);
    assert.equal(partial[SUCCESSOR]?.enabled, false);
    assert.equal(partial[other]?.enabled, true);

    const [retry] = await retireBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID }, { retired });
    assert.deepEqual(retry?.status === "retired" && retry.successors, { [SUCCESSOR]: "not-needed", [other]: "disabled-by-retirement" });
    const after = (await readAgentPluginActivations(workspaceRoot)).plugins;
    assert.deepEqual(after[SUCCESSOR], partial[SUCCESSOR]);
    assert.equal(after[other]?.enabled, false);
    assert.equal(Object.hasOwn(after, RETIRED), false);

    // A later active predecessor must respect the carried operator decision.
    await installPackage(layout, "later-predecessor", "archive-later");
    const [later] = await retireBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID }, { retired: new Map([["later-predecessor", SUCCESSOR]]) });
    assert.equal(later?.status === "retired" && later.successor, "left-disabled-by-operator");
  } finally {
    await forceRemove(cwd);
  }
});
