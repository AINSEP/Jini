import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "../legacy-test.js";

import { setAgentPluginActivation } from "../test-support.js";

import { recordBundledAgentPluginDigests } from "../test-support.js";

import { installAgentPlugin } from "../test-support.js";
import { importContainedModule, readTrustedPluginFile } from "../test-support.js";
import type { AgentPluginArchiveEntry } from "@jini-ai/core/contracts/site/agent-plugins-lifecycle";
const MAIL_ADAPTERS_FILENAME = "fixture-adapters.json";
import { resolveAgentPluginLayout } from "../test-support.js";

import { findTrustedPluginPackages, ports } from "../test-support.js";
import { createTrustedPluginFilesModule } from "../../trusted-plugin-files.js";
import { type TrustedPluginPackage } from "../../trusted-plugin-files.js";
import { forceRemove } from "../fixtures/force-remove.js";

/**
 * @file `trusted-plugin-files.ts` — the options the mail-adapter and source-control seams need from
 * the shared gate: plugin-id order, and hearing a switched-off plugin without trusting it. The gates
 * themselves are covered through each seam's own registry suite. Every case installs a REAL package.
 */

const WORKSPACE_ID = "workspace-local";
const SEAM_FILE = "host-fixture-seam.json";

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
  };
}

async function installBundled(workspaceRoot: string, pluginId: string, enabled = true, files: Readonly<Record<string, string>> = {}): Promise<void> {
  const entries = [
    fileEntry("plugin.json", JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: pluginId, version: "1.0.0" })),
    fileEntry(SEAM_FILE, "{}"),
    ...Object.entries(files).map(([name, body]) => fileEntry(name, body)),
  ];
  const archive = new Uint8Array(Buffer.from(`${pluginId}:seam`));
  const installed = await installAgentPlugin({
    archive,
    expectedSha256: createHash("sha256").update(archive).digest("hex"),
    archiveReader: {
      async *entries() {
        yield* entries;
      },
    },
    layout: resolveAgentPluginLayout(),
    workspaceId: WORKSPACE_ID,
  });
  await recordBundledAgentPluginDigests({ workspaceRoot, seeded: [{ pluginId, archiveDigest: installed.archiveDigest }] });
  await setAgentPluginActivation({ workspaceRoot, pluginId, enabled, actor: "test" }, { origin: "bundled" });
}

async function withWorkspace<T>(fn: (workspaceRoot: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "host-trusted-plugin-files-"));
  const previous = process.env.PLUGIN_ROOT;
  process.env.PLUGIN_ROOT = dir;
  try {
    return await fn(resolveAgentPluginLayout().forWorkspace({ workspaceId: WORKSPACE_ID }).root);
  } finally {
    if (previous === undefined) delete process.env.PLUGIN_ROOT;
    else process.env.PLUGIN_ROOT = previous;
    await forceRemove(dir);
  }
}

function trustedIds(verdicts: Awaited<ReturnType<typeof findTrustedPluginPackages>>): string[] {
  return verdicts.map((verdict) => ("trusted" in verdict ? verdict.trusted.pluginId : verdict.refusal));
}

test("orderByPluginId returns trusted packages sorted by plugin id", async () => {
  await withWorkspace(async (workspaceRoot) => {
    for (const pluginId of ["zeta-seam", "alpha-seam", "mid-seam"]) await installBundled(workspaceRoot, pluginId);

    const verdicts = await findTrustedPluginPackages({ workspaceId: WORKSPACE_ID, filename: SEAM_FILE, contribution: "fixtures", requireActive: true, orderByPluginId: true });

    assert.deepEqual(trustedIds(verdicts), ["alpha-seam", "mid-seam", "zeta-seam"]);
  });
});

test("onInactive hears a switched-off plugin, which is neither trusted nor refused", async () => {
  await withWorkspace(async (workspaceRoot) => {
    await installBundled(workspaceRoot, "on-seam");
    await installBundled(workspaceRoot, "off-seam", false);
    const heard: TrustedPluginPackage[] = [];

    const verdicts = await findTrustedPluginPackages({
      workspaceId: WORKSPACE_ID,
      filename: SEAM_FILE,
      contribution: "fixtures",
      requireActive: true,
      onInactive: async ({ plugin }) => {
        heard.push(plugin);
      },
    });

    assert.deepEqual(trustedIds(verdicts), ["on-seam"]);
    assert.deepEqual(heard.map((plugin) => plugin.pluginId), ["off-seam"]);
    assert.ok(heard[0]!.packageRoot.length > 0);
  });
});

test("without requireActive a switched-off plugin is trusted and onInactive is never called", async () => {
  await withWorkspace(async (workspaceRoot) => {
    await installBundled(workspaceRoot, "off-seam", false);
    let calls = 0;

    const verdicts = await findTrustedPluginPackages({
      workspaceId: WORKSPACE_ID,
      filename: SEAM_FILE,
      contribution: "fixtures",
      requireActive: false,
      onInactive: async () => {
        calls += 1;
      },
    });

    assert.deepEqual(trustedIds(verdicts), ["off-seam"]);
    assert.equal(calls, 0);
  });
});

test("unreadable activation refuses a bundled executable contribution before its module runs", async () => {
  await withWorkspace(async workspaceRoot => {
    const marker = "__trustedPluginAuditExecuted";
    await installBundled(workspaceRoot, "blocked-mail", true, {
      [MAIL_ADAPTERS_FILENAME]: JSON.stringify({ schemaVersion: 1, adapters: [{ id: "blocked-mail", label: "Blocked Mail", module: "adapter.mjs", credentialLabel: "Key" }] }),
      "adapter.mjs": `globalThis[${JSON.stringify(marker)}] = true; export default { create() { return {}; } };`,
    });
    await writeFile(path.join(workspaceRoot, "activations.json"), "{broken-json");
    const verdicts = await findTrustedPluginPackages({ workspaceId: WORKSPACE_ID, filename: MAIL_ADAPTERS_FILENAME, contribution: "mail adapters", requireActive: true });
    assert.equal(verdicts.length, 1);
    assert.ok("refusal" in verdicts[0]!);
    const first = verdicts[0]!;
    if (!("refusal" in first)) throw new Error("expected refusal");
    assert.match(first.refusal, /activation could not be read/);
    const imported: unknown[] = [];
    for (const verdict of verdicts) {
      if ('trusted' in verdict) imported.push(await importContainedModule(verdict.trusted, 'adapter.mjs'));
    }
    assert.deepEqual(imported, []);
    assert.equal((globalThis as Record<string, unknown>)[marker], undefined, "the refused module must never be imported");
  });
});

test('trusted file reads reject traversal outside the package root', async () => {
  await withWorkspace(async workspaceRoot => {
    await installBundled(workspaceRoot, 'contained-seam');
    const verdicts = await findTrustedPluginPackages({ workspaceId: WORKSPACE_ID, filename: SEAM_FILE, contribution: 'fixtures', requireActive: true });
    const first = verdicts[0]!;
    if (!('trusted' in first)) throw new Error('expected trusted fixture');
    await assert.rejects(() => readTrustedPluginFile(first.trusted, '../../../outside.txt'));
    assert.equal(await readTrustedPluginFile(first.trusted, SEAM_FILE), '{}');
  });
});

/** Publishes one more revision, keeping the earlier ones as bundled seeding does. */
async function installRevision(pluginId: string, version: string) {
  const entries = [
    fileEntry("plugin.json", JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: pluginId, version })),
    fileEntry(SEAM_FILE, "{}"),
  ];
  const archive = new Uint8Array(Buffer.from(`${pluginId}:${version}`));
  return installAgentPlugin({
    archive,
    expectedSha256: createHash("sha256").update(archive).digest("hex"),
    archiveReader: { async *entries() { yield* entries; } },
    layout: resolveAgentPluginLayout(),
    workspaceId: WORKSPACE_ID,
  }, { pruneSupersededRevisions: false });
}

async function seedTwoRevisions(workspaceRoot: string, pluginId: string) {
  const older = await installRevision(pluginId, "1.0.0");
  const shipped = await installRevision(pluginId, "2.0.0");
  await recordBundledAgentPluginDigests({ workspaceRoot, seeded: [{ pluginId, archiveDigest: shipped.archiveDigest }] });
  await setAgentPluginActivation({ workspaceRoot, pluginId, enabled: true, actor: "test" }, { origin: "bundled" });
  return { older, shipped };
}

/** Runs the gate and records every package manifest it opened, one per indexed revision. */
async function findCountingIndexedRoots(pluginId?: string) {
  const indexed: string[] = [];
  const counting = createTrustedPluginFilesModule({ ...ports, filesystem: { ...ports.filesystem, readFile: (async (file: string, encoding: "utf8") => {
    if (path.basename(file) === "plugin.json") indexed.push(path.basename(path.dirname(file)));
    return readFile(file, encoding);
  }) as typeof ports.filesystem.readFile } });
  const verdicts = await counting.findTrustedPluginPackages({ workspaceId: WORKSPACE_ID, filename: SEAM_FILE, contribution: "fixtures", requireActive: true, pluginId });
  return { verdicts, indexed };
}

test("superseded revisions of a shipped plugin are never indexed, and pluginId narrows to one plugin", async () => {
  await withWorkspace(async (workspaceRoot) => {
    const first = await seedTwoRevisions(workspaceRoot, "first-seam");
    const second = await seedTwoRevisions(workspaceRoot, "second-seam");

    const all = await findCountingIndexedRoots();
    assert.deepEqual(trustedIds(all.verdicts).sort(), ["first-seam", "second-seam"]);
    assert.deepEqual([...all.indexed].sort(), [first.shipped.archiveDigest, second.shipped.archiveDigest].sort());

    const one = await findCountingIndexedRoots("second-seam");
    assert.deepEqual(trustedIds(one.verdicts), ["second-seam"]);
    assert.deepEqual(one.indexed, [second.shipped.archiveDigest]);
  });
});

for (const [fault, manifest] of [
  ["is corrupt", "{"],
  ["names another plugin", JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "impostor-seam", version: "2.0.0" })],
] as const) {
  test(`a shipped copy that ${fault} still falls back to the older revision's refusal`, async () => {
    await withWorkspace(async (workspaceRoot) => {
      const { older, shipped } = await seedTwoRevisions(workspaceRoot, "broken-seam");
      const file = path.join(shipped.packageRoot, "plugin.json");
      await chmod(file, 0o644);
      await writeFile(file, manifest);

      const { verdicts, indexed } = await findCountingIndexedRoots();

      assert.equal(verdicts.length, 1);
      assert.match(trustedIds(verdicts)[0]!, new RegExp(`installed digest ${older.archiveDigest.slice(0, 12)} is not the one this build shipped`));
      assert.deepEqual([...indexed].sort(), [older.archiveDigest, shipped.archiveDigest].sort());
    });
  });
}
