/** Updating a skill installed from GitHub. Checking reads; applying happens only on an explicit call
 *  naming the commit that was checked, and a failure puts the installed copy back. */
import path from "node:path";
import { createTwoFilesPatch } from "diff";
import type { SkillFileChange, SkillUpdateCheck } from "@jini-ai/core/contracts/site/installed-skill";
import { containedDirectory, layoutFor, locked, managedDirectory, notifyChanged, writeStagedSkill, type InstallerEnv } from "./installer-env.js";
import { fetchGitHubSkill, latestGitHubSkillCommit, openGitHubSkillTree, validateGitHubSkillSource, type GitHubSkillSource } from "./github.js";
import { readSkillState } from "./state.js";
import { MAX_SKILL_FILE_BYTES, SkillInputError, validateSkillFiles, type SkillBundleOptions } from "./validation.js";
import { hasSeparatorOrNul } from "./unsafe-chars.js";
import type { SkillFetchPort } from "./ports.js";

export interface SkillUpdateTarget { readonly workspaceId: string; readonly toolId: string }
/** `fetch` overrides the installer's own transport for one call. */
export interface SkillUpdateCallOptions { readonly fetch?: SkillFetchPort | undefined }
export interface SkillUpdatePolicy {
  readonly bundle?: SkillBundleOptions | undefined;
  readonly checkCompatibility?: ((required: { workspaceId: string; prepared: PreparedUpdate }) => boolean | void | Promise<boolean | void>) | undefined;
}
type PreparedUpdate = ReturnType<typeof validateSkillFiles> & { toolId: string; source: GitHubSkillSource };
type Files = ReadonlyMap<string, string>;

/** The installed folder, its record and its GitHub source; anything else has no source to check. */
async function installedFromGitHub<Source extends object>({ env, target, options }: {
  env: InstallerEnv<Source>; target: SkillUpdateTarget; options: SkillUpdateCallOptions;
}) {
  const directory = await managedDirectory({ env, required: target });
  const layout = layoutFor({ env, workspaceId: target.workspaceId });
  const state = await readSkillState<Source>({ directory, stateFileName: layout.stateFileName, legacyStateFileNames: layout.legacyStateFileNames, filesystem: env.deps.filesystem, validateSource: (env.deps.sourceCatalog ?? env.deps).validateSource });
  const fetch = options.fetch ?? env.deps.fetch;
  if (!fetch || !validateGitHubSkillSource({ source: state.source })) throw new SkillInputError({ message: "Only skills installed from GitHub can be updated." });
  return { directory, layout, enabled: state.enabled, source: state.source as GitHubSkillSource, fetch };
}

/** Everything in the installed folder except the engine's own records, as path → bytes. A link or an
 *  oversized file the person put there has no bytes. */
async function readInstalledFiles<Source extends object>({ env, directory, records }: {
  env: InstallerEnv<Source>; directory: string; records: readonly string[];
}): Promise<Map<string, Uint8Array | null>> {
  const { filesystem } = env.deps;
  if (!filesystem.readdir) throw new SkillInputError({ message: "This host cannot list installed skill files." });
  const files = new Map<string, Uint8Array | null>();
  const walk = async (folder: string): Promise<void> => {
    for (const name of await filesystem.readdir!({ path: path.join(directory, folder) })) {
      const relative = folder ? `${folder}/${name}` : name;
      if (records.includes(relative) || /^\.skill-state-.*\.tmp$/.test(relative)) continue;
      const file = path.join(directory, relative);
      const info = await filesystem.lstat({ path: file });
      if (info.kind === "directory") await walk(relative);
      else files.set(relative, await regularFileBytes({ env, file, info }));
    }
  };
  await walk("");
  return files;
}

async function regularFileBytes<Source extends object>({ env, file, info }: {
  env: InstallerEnv<Source>; file: string; info: { kind: string; size: number };
}): Promise<Uint8Array | null> {
  if (info.kind !== "file" || info.size > MAX_SKILL_FILE_BYTES) return null;
  return env.deps.filesystem.readFile({ path: file, maxBytes: MAX_SKILL_FILE_BYTES });
}

function sameFiles(a: Files, b: Files): boolean {
  return a.size === b.size && [...a].every(([file, id]) => b.get(file) === id);
}

/** Absent on both sides, or the same bytes; an unreadable installed entry matches nothing. */
function sameBytes(a: Uint8Array | null | undefined, b: Uint8Array | undefined): boolean {
  if (!a || !b) return a === undefined && b === undefined;
  return Buffer.from(a).equals(b);
}

/** Text only when the bytes are valid UTF-8 without NUL; `null` otherwise. */
function asText(bytes: Uint8Array | null): string | null {
  if (!bytes || bytes.includes(0)) return null;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { return null; }
}

function changeKind(before: Uint8Array | null | undefined, after: Uint8Array | undefined): SkillFileChange["change"] {
  if (before === undefined) return "added";
  return after === undefined ? "removed" : "changed";
}

/** One differing file, from the installed bytes to the source's; `undefined` marks the absent side. */
function fileChange({ file, before, after }: { file: string; before: Uint8Array | null | undefined; after: Uint8Array | undefined }): SkillFileChange {
  const change = changeKind(before, after);
  const from = before === undefined ? "" : asText(before);
  const to = after === undefined ? "" : asText(after);
  if (from === null || to === null) return { path: file, change, binary: true };
  return { path: file, change, diff: createTwoFilesPatch(file, file, from, to, "installed", "source") };
}

type SkillTree = Awaited<ReturnType<typeof openGitHubSkillTree>>;

/** Compares the installed copy with what was installed and with what the source has now. A file the
 *  source did not touch is downloaded once. */
async function compareCopies({ installed, base, latest }: { installed: ReadonlyMap<string, Uint8Array | null>; base: SkillTree; latest: SkillTree }) {
  const changes: SkillFileChange[] = [];
  let locallyEdited = false;
  for (const file of [...new Set([...installed.keys(), ...base.files.keys(), ...latest.files.keys()])].sort()) {
    const baseId = base.files.get(file), latestId = latest.files.get(file);
    const original = baseId === undefined ? undefined : await base.read({ sha: baseId });
    const before = installed.get(file);
    locallyEdited ||= !sameBytes(before, original);
    let after = original;
    if (latestId !== baseId) after = latestId === undefined ? undefined : await latest.read({ sha: latestId });
    if (!sameBytes(before, after)) changes.push(fileChange({ file, before, after }));
  }
  return { locallyEdited, changes };
}

export async function checkSkillUpdate<Source extends object>({ env, target }: { env: InstallerEnv<Source>; target: SkillUpdateTarget }, options: SkillUpdateCallOptions = {}): Promise<SkillUpdateCheck> {
  const { directory, layout, source, fetch } = await installedFromGitHub({ env, target, options });
  const { githubUrl, commit: installedCommit } = source;
  const commit = await latestGitHubSkillCommit({ githubUrl, fetch });
  const base = await openGitHubSkillTree({ githubUrl, fetch, commit: installedCommit });
  const latest = commit === installedCommit ? base : await openGitHubSkillTree({ githubUrl, fetch, commit });
  const installed = await readInstalledFiles({ env, directory, records: [layout.stateFileName, ...layout.legacyStateFileNames ?? []] });
  const compared = await compareCopies({ installed, base, latest });
  return { updateAvailable: !sameFiles(base.files, latest.files), commit, installedCommit, ...compared };
}

/** Fetches and validates the checked commit through the install path's own validator. */
async function prepareUpdate<Source extends object>({ env, input, options, policy }: {
  env: InstallerEnv<Source>; input: SkillUpdateTarget & { commit: string }; options: SkillUpdateCallOptions; policy: SkillUpdatePolicy;
}): Promise<PreparedUpdate> {
  const { source, fetch } = await installedFromGitHub({ env, target: input, options });
  // Only the folder's current commit: any other id (an old one, or one from a fork) was never shown.
  if (input.commit !== await latestGitHubSkillCommit({ githubUrl: source.githubUrl, fetch })) {
    throw new SkillInputError({ message: "The skill's source has changed since that check. Check for the update again." });
  }
  const fetched = await fetchGitHubSkill({ githubUrl: source.githubUrl, fetch }, { at: input.commit });
  const validated = validateSkillFiles({ files: fetched.files, yamlReader: env.deps.yamlReader }, policy.bundle);
  const toolId = env.deps.toolId({ name: validated.name });
  if (toolId !== input.toolId) throw new SkillInputError({ message: `The update renames the skill to '${validated.name}'. Remove the skill and install it again.` });
  const prepared = { ...validated, toolId, source: fetched.source };
  if (await policy.checkCompatibility?.({ workspaceId: input.workspaceId, prepared }) === false) throw new SkillInputError({ message: "Skill is incompatible with the host." });
  return prepared;
}

/** Swaps the validated files in beside a kept copy of the old folder, which goes back on any failure. */
async function replaceInstalled<Source extends object>({ env, target, prepared, options }: {
  env: InstallerEnv<Source>; target: SkillUpdateTarget; prepared: PreparedUpdate; options: SkillUpdateCallOptions;
}): Promise<void> {
  const { filesystem } = env.deps;
  const { directory, layout, enabled } = await installedFromGitHub({ env, target, options });
  const id = env.deps.ids.next({});
  if (!id || hasSeparatorOrNul({ value: id })) throw new SkillInputError({ message: "Invalid skill temporary id." });
  await filesystem.mkdir({ path: layout.stagingRoot });
  const staging = await filesystem.mkdtemp({ prefix: path.join(layout.stagingRoot, "skill-") });
  const previous = path.join(layout.stagingRoot, containedDirectory("", `previous-${id}`));
  try {
    await writeStagedSkill({ env, staged: { staging, layout, prepared, enabled } });
    await filesystem.rename({ from: directory, to: previous });
    try {
      await filesystem.rename({ from: staging, to: directory });
      await notifyChanged({ env, ...target });
    } catch (error) {
      await filesystem.remove({ path: directory }, { recursive: true, force: true });
      await filesystem.rename({ from: previous, to: directory });
      // The host may have seen the new files before it failed; the original failure is what is thrown.
      await Promise.allSettled([notifyChanged({ env, ...target })]);
      throw error;
    }
  } finally { await filesystem.remove({ path: staging }, { recursive: true, force: true }); }
  // The update is in place; a leftover copy in the staging root must not report it as failed.
  await Promise.allSettled([filesystem.remove({ path: previous }, { recursive: true, force: true })]);
}

export async function applySkillUpdate<Source extends object>({ env, input, policy }: {
  env: InstallerEnv<Source>; input: SkillUpdateTarget & { commit: string }; policy: SkillUpdatePolicy;
}, options: SkillUpdateCallOptions = {}): Promise<SkillUpdateTarget & { commit: string; updated: true }> {
  if (!/^[a-f0-9]{40}$/.test(input.commit)) throw new SkillInputError({ message: "commit must be the commit the update check returned." });
  const target = { workspaceId: input.workspaceId, toolId: input.toolId };
  const prepared = await prepareUpdate({ env, input, options, policy });
  await locked({ env, workspaceId: input.workspaceId, work: () => replaceInstalled({ env, target, prepared, options }) });
  return { ...target, commit: input.commit, updated: true };
}
