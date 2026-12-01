import path from "node:path";
import { SkillInputError, validateSkillFiles } from "./validation.js";
import type { SkillInstallInput, SkillUploadFile } from "@jini-ai/core/contracts/site/skills-install";
import { readSkillArchive } from "./archive.js";
import { fetchGitHubSkill, type GitHubSkillSource } from "./github.js";
import { readSkillState } from "./state.js";
import type { SkillInstallDeps } from "./ports.js";
import { hasSeparatorOrNul } from "./unsafe-chars.js";

export interface ManagedSkill { readonly toolId: string; readonly name: string; readonly description: string; readonly enabled: boolean; readonly source: "uploaded" | GitHubSkillSource }
/** A fetched and fully validated skill package, not yet written. Holding the validated bytes (not
 * the source) means commitSkillInstall writes exactly what was validated, with no second fetch. */
export interface PreparedSkillInstall {
  readonly toolId: string; readonly name: string; readonly description: string; readonly source: ManagedSkill["source"];
  readonly files: ReturnType<typeof validateSkillFiles>["files"];
}
/** Fetch/decode and validate before asking for mutation approval. No filesystem writes. */
export async function prepareSkillInstall(required: { input: SkillInstallInput; deps: Pick<SkillInstallDeps, "fetch" | "archiveReader" | "yamlReader" | "toolId"> }, _optional = {}): Promise<PreparedSkillInstall> {
  const { input, deps } = required;
  let upload: readonly SkillUploadFile[];
  let source: ManagedSkill["source"] = "uploaded";
  if ("url" in input) throw new SkillInputError({ message: "A skill source provider is required for URL installation." });
  if ("githubUrl" in input) {
    if (!deps.fetch) throw new SkillInputError({ message: "A legacy GitHub fetch transport is required." });
    ({ files: upload, source } = await fetchGitHubSkill({ githubUrl: input.githubUrl, fetch: deps.fetch }));
  }
  else if ("archiveBase64" in input) upload = await readSkillArchive({ base64: input.archiveBase64, archiveReader: deps.archiveReader });
  else upload = input.files;
  const validated = validateSkillFiles({ files: upload, yamlReader: deps.yamlReader });
  return { ...validated, toolId: deps.toolId({ name: validated.name }), source };
}
export interface SkillInstaller {
  commitSkillInstall(required: { workspaceId: string; prepared: PreparedSkillInstall }): Promise<ManagedSkill>;
  listManagedSkills(required: { workspaceId: string }): Promise<ManagedSkill[]>;
  setSkillEnabled(required: { workspaceId: string; toolId: string; enabled: boolean }): Promise<void>;
  uninstallSkill(required: { workspaceId: string; toolId: string }): Promise<void>;
}

type InstallerDeps = Pick<SkillInstallDeps, "layout" | "filesystem" | "ids" | "toolSourceLoader">;

/** The ports and instance-local mutation queues one installer shares across its operations. */
interface InstallerEnv {
  deps: InstallerDeps;
  queues: Map<string, Promise<unknown>>;
}

function layoutFor({ env, workspaceId }: {
  env: InstallerEnv;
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
async function locked<T>({ env, workspaceId, work }: {
  env: InstallerEnv;
  workspaceId: string;
  work: () => Promise<T>;
}): Promise<T> {
  const key = layoutFor({ env, workspaceId }).workspaceRoot;
  const result = (env.queues.get(key) ?? Promise.resolve()).catch(() => {}).then(work);
  env.queues.set(key, result);
  try { return await result; }
  finally { if (env.queues.get(key) === result) env.queues.delete(key); }
}

async function listManagedSkills({ env, required }: { env: InstallerEnv; required: { workspaceId: string } }): Promise<ManagedSkill[]> {
  const { deps } = env;
  const layout = layoutFor({ env, workspaceId: required.workspaceId });
  const sources = await deps.toolSourceLoader.load(required, { includeDisabled: true });
  return Promise.all(sources.map(async skill => {
    const directory = containedDirectory(layout.workspaceRoot, skill.directory);
    return { toolId: skill.id, name: skill.skillName, description: skill.description,
      ...await readSkillState({ directory, stateFileName: layout.stateFileName, legacyStateFileNames: layout.legacyStateFileNames, filesystem: deps.filesystem }) };
  }));
}

async function managedDirectory({ env, required }: { env: InstallerEnv; required: { workspaceId: string; toolId: string } }): Promise<string> {
  const { deps } = env;
  const skill = (await deps.toolSourceLoader.load({ workspaceId: required.workspaceId }, { includeDisabled: true })).find(source => source.id === required.toolId);
  if (!skill) throw new SkillInputError({ message: "Skill was not found." });
  const directory = containedDirectory(layoutFor({ env, workspaceId: required.workspaceId }).workspaceRoot, skill.directory);
  if ((await deps.filesystem.lstat({ path: directory })).kind !== "directory") throw new SkillInputError({ message: "Skill directory must be a regular directory." });
  return directory;
}

/** Writes the validated files plus the state file into `staging`; the caller owns cleanup. */
async function writeStagedSkill({ env, staged }: { env: InstallerEnv; staged: { staging: string; layout: ReturnType<typeof layoutFor>; prepared: PreparedSkillInstall } }): Promise<void> {
  const { filesystem } = env.deps;
  const { staging, layout, prepared } = staged;
  for (const [relative, bytes] of prepared.files) {
    const target = path.join(staging, relative);
    await filesystem.mkdir({ path: path.dirname(target) });
    await filesystem.writeFile({ path: target, bytes, exclusive: true, mode: 0o600 });
  }
  await filesystem.writeFile({ path: path.join(staging, layout.stateFileName), bytes: Buffer.from(JSON.stringify({ enabled: true, source: prepared.source })), exclusive: true, mode: 0o600 });
}

async function commitSkillInstall({ env, input }: { env: InstallerEnv; input: { workspaceId: string; prepared: PreparedSkillInstall } }): Promise<ManagedSkill> {
  const { filesystem } = env.deps;
  const validated = input.prepared;
  const { toolId, source } = validated;
  const layout = layoutFor({ env, workspaceId: input.workspaceId });
  return locked({
    env,
    workspaceId: input.workspaceId,
    work: async () => {
    if ((await listManagedSkills({ env, required: input })).some(skill => skill.toolId === toolId)) throw new SkillInputError({ message: `Skill '${validated.name}' is already installed. Remove it before installing another version.` });
    await filesystem.mkdir({ path: layout.workspaceRoot });
    await filesystem.mkdir({ path: layout.stagingRoot });
    const staging = await filesystem.mkdtemp({ prefix: path.join(layout.stagingRoot, "skill-") });
    try {
      await writeStagedSkill({ env, staged: { staging, layout, prepared: validated } });
      await filesystem.rename({ from: staging, to: path.join(layout.workspaceRoot, validated.name) });
      return { toolId, name: validated.name, description: validated.description, enabled: true, source };
    } finally { await filesystem.remove({ path: staging }, { recursive: true, force: true }); }
  },
  });
}

async function writeSkillEnabledState({ env, input }: { env: InstallerEnv; input: { workspaceId: string; toolId: string; enabled: boolean } }): Promise<void> {
  const { deps } = env;
  const directory = await managedDirectory({ env, required: input });
  const layout = layoutFor({ env, workspaceId: input.workspaceId });
  const state = await readSkillState({ directory, stateFileName: layout.stateFileName, legacyStateFileNames: layout.legacyStateFileNames, filesystem: deps.filesystem });
  const id = deps.ids.next({});
  if (!id || hasSeparatorOrNul({ value: id })) throw new SkillInputError({ message: "Invalid skill temporary id." });
  const temporary = path.join(directory, `.skill-state-${id}.tmp`);
  try {
    // A rejected write can leave partial bytes; cleanup must cover writing as well as rename.
    await deps.filesystem.writeFile({ path: temporary, bytes: Buffer.from(JSON.stringify({ ...state, enabled: input.enabled })), exclusive: true, mode: 0o600 });
    await deps.filesystem.rename({ from: temporary, to: path.join(directory, layout.stateFileName) });
  }
  finally { await deps.filesystem.remove({ path: temporary }, { force: true }); }
}

async function setSkillEnabled({ env, input }: { env: InstallerEnv; input: { workspaceId: string; toolId: string; enabled: boolean } }): Promise<void> {
  if (typeof input.enabled !== "boolean") throw new SkillInputError({ message: "enabled must be a boolean." });
  await locked({
    env,
    workspaceId: input.workspaceId,
    work: () => writeSkillEnabledState({ env, input }),
  });
}

async function uninstallSkill({ env, input }: { env: InstallerEnv; input: { workspaceId: string; toolId: string } }): Promise<void> {
  await locked({
    env,
    workspaceId: input.workspaceId,
    work: async () => env.deps.filesystem.remove({ path: await managedDirectory({ env, required: input }) }, { recursive: true }),
  });
}

/** Validate before writes; publish via rename, with instance-local queues keyed by resolved root.
 * Cross-process exclusivity remains the host filesystem/layout adapter's responsibility.
 */
export function createSkillInstaller(deps: InstallerDeps, _optional: Record<string, never> = {}): SkillInstaller {
  const env: InstallerEnv = { deps, queues: new Map() };
  return {
    listManagedSkills: required => listManagedSkills({ env, required }),
    commitSkillInstall: input => commitSkillInstall({ env, input }),
    setSkillEnabled: input => setSkillEnabled({ env, input }),
    uninstallSkill: input => uninstallSkill({ env, input }),
  };
}

function containedDirectory(root: string, directory: string): string {
  if (!directory || directory === "." || directory === ".." || hasSeparatorOrNul({ value: directory })) throw new SkillInputError({ message: "Skill directory must be one safe segment." });
  return path.join(root, directory);
}
