/** What the workspace installer's operations share: its ports, its per-root mutation queue and the
 *  guarded paths under the host's skill roots. */
import path from "node:path";
import { SkillInputError } from "./validation.js";
import type { SkillInstallDeps } from "./ports.js";
import { hasSeparatorOrNul } from "./unsafe-chars.js";

export type OnChanged = (required: { workspaceId: string; toolId: string }) => void | Promise<void>;

/** The ports and instance-local mutation queues one installer shares across its operations. */
export interface InstallerEnv<Source extends object> {
  deps: SkillInstallDeps<Source>;
  onChanged: OnChanged | undefined;
  queues: Map<string, Promise<unknown>>;
}

export function layoutFor<Source extends object>({ env, workspaceId }: {
  env: InstallerEnv<Source>;
  workspaceId: string;
}) {
  const layout = env.deps.layout.resolve({ workspaceId });
  if (!path.isAbsolute(layout.workspaceRoot) || !path.isAbsolute(layout.stagingRoot)) throw new SkillInputError({ message: "Skill roots must be absolute." });
  for (const name of [layout.stateFileName, ...layout.legacyStateFileNames ?? []]) {
    if (!name || hasSeparatorOrNul({ value: name }) || [".", ".."].includes(name) || ["SKILL.md", "README.md", "LICENSE", "references", "scripts", "assets"].includes(name)) throw new SkillInputError({ message: "Invalid skill state file name." });
  }
  return layout;
}

/** Serializes mutations in this server without leaving persistent locks after a crash. */
export async function locked<Source extends object, T>({ env, workspaceId, work }: {
  env: InstallerEnv<Source>;
  workspaceId: string;
  work: () => Promise<T>;
}): Promise<T> {
  const key = layoutFor({ env, workspaceId }).workspaceRoot;
  // A failed earlier mutation answered its own caller; the next one runs either way.
  const result = (env.queues.get(key) ?? Promise.resolve()).then(work, work);
  env.queues.set(key, result);
  try { return await result; }
  finally { if (env.queues.get(key) === result) env.queues.delete(key); }
}

export async function managedDirectory<Source extends object>({ env, required }: { env: InstallerEnv<Source>; required: { workspaceId: string; toolId: string } }, _optional = {}): Promise<string> {
  const { deps } = env;
  const skill = (await deps.toolSourceLoader.load({ workspaceId: required.workspaceId }, { includeDisabled: true })).find(source => source.id === required.toolId);
  if (!skill) throw new SkillInputError({ message: "Skill was not found." });
  const directory = containedDirectory(layoutFor({ env, workspaceId: required.workspaceId }).workspaceRoot, skill.directory);
  if ((await deps.filesystem.lstat({ path: directory })).kind !== "directory") throw new SkillInputError({ message: "Skill directory must be a regular directory." });
  return directory;
}

export async function notifyChanged<Source extends object>({ env, workspaceId, toolId }: {
  env: InstallerEnv<Source>;
  workspaceId: string;
  toolId: string;
}): Promise<void> {
  await env.onChanged?.({ workspaceId, toolId });
}

/** Writes the validated files plus the state file into `staging`; the caller owns cleanup. */
export async function writeStagedSkill<Source extends object>({ env, staged }: { env: InstallerEnv<Source>; staged: { staging: string; layout: ReturnType<typeof layoutFor>; prepared: { files: ReadonlyMap<string, Uint8Array>; source: unknown }; enabled?: boolean } }, _optional = {}): Promise<void> {
  const { filesystem } = env.deps;
  const { staging, layout, prepared, enabled = true } = staged;
  const reserved = [layout.stateFileName, ...layout.legacyStateFileNames ?? []];
  if (reserved.some(name => prepared.files.has(name))) {
    throw new SkillInputError({ message: "A skill notice uses a reserved state file name." });
  }
  for (const [relative, bytes] of prepared.files) {
    const target = path.join(staging, relative);
    await filesystem.mkdir({ path: path.dirname(target) });
    await filesystem.writeFile({ path: target, bytes, exclusive: true, mode: 0o600 });
  }
  await filesystem.writeFile({ path: path.join(staging, layout.stateFileName), bytes: Buffer.from(JSON.stringify({ enabled, source: prepared.source })), exclusive: true, mode: 0o600 });
}

export function containedDirectory(root: string, directory: string): string {
  if (!directory || directory === "." || directory === ".." || hasSeparatorOrNul({ value: directory })) throw new SkillInputError({ message: "Skill directory must be one safe segment." });
  return path.join(root, directory);
}
