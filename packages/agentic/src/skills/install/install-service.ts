import path from "node:path";
import { SkillInputError, validateSkillFiles, type SkillBundleOptions } from "./validation.js";
import type { SkillInstallInput, SkillUploadFile } from "@jini-ai/core/contracts/site/skills-install";
import { readSkillArchive } from "./archive.js";
import { fetchGitHubSkill, type GitHubSkillSource } from "./github.js";
import { readSkillState } from "./state.js";
import type { SkillInstallDeps, SkillPreparationDeps } from "./ports.js";
import { hasSeparatorOrNul } from "./unsafe-chars.js";

interface SkillInstallMetadata {
  readonly frontmatter?: Readonly<Record<string, unknown>>;
  readonly requestedTools?: readonly string[];
}

export interface ManagedSkill<Source extends object = GitHubSkillSource> extends SkillInstallMetadata { readonly toolId: string; readonly name: string; readonly description: string; readonly enabled: boolean; readonly source: "uploaded" | GitHubSkillSource | Source }
/** A fetched and fully validated skill package, not yet written. Holding the validated bytes (not
 * the source) means commitSkillInstall writes exactly what was validated, with no second fetch. */
export interface PreparedSkillInstall<Source extends object = GitHubSkillSource> extends SkillInstallMetadata {
  readonly toolId: string; readonly name: string; readonly description: string; readonly source: ManagedSkill<Source>["source"];
  readonly files: ReturnType<typeof validateSkillFiles>["files"];
}
/** Fetch/decode and validate before asking for mutation approval. No filesystem writes. */
export async function prepareSkillInstall<Source extends object = GitHubSkillSource>(required: { input: SkillInstallInput; deps: SkillPreparationDeps<Source> }, options: SkillBundleOptions = {}): Promise<PreparedSkillInstall<Source>> {
  const { input, deps } = required;
  let upload: readonly SkillUploadFile[];
  let source: ManagedSkill<Source>["source"] = "uploaded";
  if ("url" in input || "githubUrl" in input) ({ files: upload, source } = await fetchRemoteSkill({ input, deps }));
  else if ("archiveBase64" in input) upload = await readSkillArchive({ base64: input.archiveBase64, archiveReader: deps.archiveReader });
  else upload = input.files;
  const validated = validateSkillFiles({ files: upload, yamlReader: deps.yamlReader }, options);
  return { ...validated, toolId: deps.toolId({ name: validated.name }), source };
}
/** Source selection only; installation validation and mutation stay in the existing lifecycle.
 * Normalized URLs never fall back to GitHub. An injected provider owns legacy aliases too.
 * @throws SkillInputError for missing provider configuration or refused provenance.
 */
async function fetchRemoteSkill<Source extends object>({ input, deps }: {
  input: { readonly url: string } | { readonly githubUrl: string };
  deps: Pick<SkillPreparationDeps<Source>, "fetch" | "fetchSource" | "validateSource" | "sourceCatalog">;
}, _optional: Record<string, never> = {}): Promise<{ readonly files: readonly SkillUploadFile[]; readonly source: GitHubSkillSource | Source }> {
  // Keep catalog fetching and provenance validation paired.
  const provider = deps.sourceCatalog ?? deps;
  if (provider.fetchSource) {
    if (!provider.validateSource) throw new SkillInputError({ message: "Skill source provenance validation is required." });
    const result = await provider.fetchSource({ url: "url" in input ? input.url : input.githubUrl }, {});
    if (!isSourceObject(result.source) || !provider.validateSource({ source: result.source }, {})) throw new SkillInputError({ message: "Invalid skill source provenance." });
    return result;
  }
  if ("url" in input) throw new SkillInputError({ message: "A skill source provider is required for URL installation." });
  if (!deps.fetch) throw new SkillInputError({ message: "A legacy GitHub fetch transport is required." });
  return fetchGitHubSkill({ githubUrl: input.githubUrl, fetch: deps.fetch });
}

function isSourceObject(source: unknown): boolean {
  return !!source && typeof source === "object" && !Array.isArray(source);
}

export interface SkillInstallOperations<Source extends object = GitHubSkillSource> {
  prepareSkillInstall(required: SkillInstallInput): Promise<PreparedSkillInstall<Source>>;
  commitSkillInstall(required: { workspaceId: string; prepared: PreparedSkillInstall<Source> }): Promise<ManagedSkill<Source>>;
  installSkill(required: SkillInstallInput): Promise<ManagedSkill<Source>>;
}

export interface SkillInstaller<Source extends object = GitHubSkillSource> extends SkillInstallOperations<Source> {
  listManagedSkills(required: { workspaceId: string }): Promise<ManagedSkill<Source>[]>;
  setSkillEnabled(required: { workspaceId: string; toolId: string; enabled: boolean }): Promise<void>;
  uninstallSkill(required: { workspaceId: string; toolId: string }): Promise<void>;
}

type OnChanged = (required: { workspaceId: string; toolId: string }) => void | Promise<void>;

export interface PublishedSkillInstall<Source extends object = GitHubSkillSource> extends ManagedSkill<Source> {
  readonly workspaceId: string;
  readonly files: PreparedSkillInstall<Source>["files"];
}

export interface SkillInstallerOptions<Source extends object = GitHubSkillSource> {
  bundle?: SkillBundleOptions;
  onChanged?: OnChanged;
  /** Takes ownership of persistence and duplicate handling for validated installs. */
  publish?: (installed: PublishedSkillInstall<Source>) => Promise<void>;
  /** Return false or throw to refuse the prepared bundle before either persistence path runs. */
  checkCompatibility?: (required: { workspaceId: string; prepared: PreparedSkillInstall<Source> }) => boolean | void | Promise<boolean | void>;
}


/** The ports and instance-local mutation queues one installer shares across its operations. */
interface InstallerEnv<Source extends object> {
  deps: SkillInstallDeps<Source>;
  onChanged: OnChanged | undefined;
  queues: Map<string, Promise<unknown>>;
}

function layoutFor<Source extends object>({ env, workspaceId }: {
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
async function locked<Source extends object, T>({ env, workspaceId, work }: {
  env: InstallerEnv<Source>;
  workspaceId: string;
  work: () => Promise<T>;
}): Promise<T> {
  const key = layoutFor({ env, workspaceId }).workspaceRoot;
  const result = (env.queues.get(key) ?? Promise.resolve()).catch(() => {}).then(work);
  env.queues.set(key, result);
  try { return await result; }
  finally { if (env.queues.get(key) === result) env.queues.delete(key); }
}

async function listManagedSkills<Source extends object>({ env, required }: { env: InstallerEnv<Source>; required: { workspaceId: string } }, _optional = {}): Promise<ManagedSkill<Source>[]> {
  const { deps } = env;
  const layout = layoutFor({ env, workspaceId: required.workspaceId });
  const sources = await deps.toolSourceLoader.load(required, { includeDisabled: true });
  return Promise.all(sources.map(async skill => {
    const directory = containedDirectory(layout.workspaceRoot, skill.directory);
    return { toolId: skill.id, name: skill.skillName, description: skill.description,
      ...await readSkillState<Source>({ directory, stateFileName: layout.stateFileName, legacyStateFileNames: layout.legacyStateFileNames, filesystem: deps.filesystem, validateSource: (deps.sourceCatalog ?? deps).validateSource }) };
  }));
}

async function managedDirectory<Source extends object>({ env, required }: { env: InstallerEnv<Source>; required: { workspaceId: string; toolId: string } }, _optional = {}): Promise<string> {
  const { deps } = env;
  const skill = (await deps.toolSourceLoader.load({ workspaceId: required.workspaceId }, { includeDisabled: true })).find(source => source.id === required.toolId);
  if (!skill) throw new SkillInputError({ message: "Skill was not found." });
  const directory = containedDirectory(layoutFor({ env, workspaceId: required.workspaceId }).workspaceRoot, skill.directory);
  if ((await deps.filesystem.lstat({ path: directory })).kind !== "directory") throw new SkillInputError({ message: "Skill directory must be a regular directory." });
  return directory;
}

async function notifyChanged<Source extends object>({ env, workspaceId, toolId }: {
  env: InstallerEnv<Source>;
  workspaceId: string;
  toolId: string;
}): Promise<void> {
  await env.onChanged?.({ workspaceId, toolId });
}

/** Writes the validated files plus the state file into `staging`; the caller owns cleanup. */
async function writeStagedSkill<Source extends object>({ env, staged }: { env: InstallerEnv<Source>; staged: { staging: string; layout: ReturnType<typeof layoutFor>; prepared: PreparedSkillInstall<Source> } }, _optional = {}): Promise<void> {
  const { filesystem } = env.deps;
  const { staging, layout, prepared } = staged;
  const reserved = [layout.stateFileName, ...layout.legacyStateFileNames ?? []];
  if (reserved.some(name => prepared.files.has(name))) {
    throw new SkillInputError({ message: "A skill notice uses a reserved state file name." });
  }
  for (const [relative, bytes] of prepared.files) {
    const target = path.join(staging, relative);
    await filesystem.mkdir({ path: path.dirname(target) });
    await filesystem.writeFile({ path: target, bytes, exclusive: true, mode: 0o600 });
  }
  await filesystem.writeFile({ path: path.join(staging, layout.stateFileName), bytes: Buffer.from(JSON.stringify({ enabled: true, source: prepared.source })), exclusive: true, mode: 0o600 });
}

async function commitSkillInstall<Source extends object>({ env, input }: { env: InstallerEnv<Source>; input: { workspaceId: string; prepared: PreparedSkillInstall<Source> } }, _optional = {}): Promise<ManagedSkill<Source>> {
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
      await notifyChanged({ env, workspaceId: input.workspaceId, toolId });
      return { toolId, name: validated.name, description: validated.description, enabled: true, source, ...installMetadata(validated) };
    } finally { await filesystem.remove({ path: staging }, { recursive: true, force: true }); }
  },
  });
}

async function writeSkillEnabledState<Source extends object>({ env, input }: { env: InstallerEnv<Source>; input: { workspaceId: string; toolId: string; enabled: boolean } }, _optional = {}): Promise<void> {
  const { deps } = env;
  const directory = await managedDirectory({ env, required: input });
  const layout = layoutFor({ env, workspaceId: input.workspaceId });
  const state = await readSkillState<Source>({ directory, stateFileName: layout.stateFileName, legacyStateFileNames: layout.legacyStateFileNames, filesystem: deps.filesystem, validateSource: (deps.sourceCatalog ?? deps).validateSource });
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

async function setSkillEnabled<Source extends object>({ env, input }: { env: InstallerEnv<Source>; input: { workspaceId: string; toolId: string; enabled: boolean } }, _optional = {}): Promise<void> {
  if (typeof input.enabled !== "boolean") throw new SkillInputError({ message: "enabled must be a boolean." });
  await locked({
    env,
    workspaceId: input.workspaceId,
    work: async () => {
    await writeSkillEnabledState({ env, input: input });
    await notifyChanged({ env, workspaceId: input.workspaceId, toolId: input.toolId });
  },
  });
}

async function uninstallSkill<Source extends object>({ env, input }: { env: InstallerEnv<Source>; input: { workspaceId: string; toolId: string } }, _optional = {}): Promise<void> {
  await locked({
    env,
    workspaceId: input.workspaceId,
    work: async () => {
    await env.deps.filesystem.remove({ path: await managedDirectory({ env, required: input }) }, { recursive: true });
    await notifyChanged({ env, workspaceId: input.workspaceId, toolId: input.toolId });
  },
  });
}

export function createSkillInstaller<Source extends object = GitHubSkillSource>(deps: SkillPreparationDeps<Source> & { layout?: never }, optional: SkillInstallerOptions<Source> & Required<Pick<SkillInstallerOptions<Source>, "publish">>): SkillInstallOperations<Source>;
export function createSkillInstaller<Source extends object = GitHubSkillSource>(deps: SkillInstallDeps<Source>, optional?: SkillInstallerOptions<Source>): SkillInstaller<Source>;
export function createSkillInstaller<Source extends object = GitHubSkillSource>(deps: SkillInstallDeps<Source> | SkillPreparationDeps<Source>, optional: SkillInstallerOptions<Source> = {}): SkillInstallOperations<Source> {
  const publish = optional.publish;
  // A registry-backed install can run without workspace management ports.
  const workspace = "layout" in deps ? workspaceInstaller({ deps, onChanged: optional.onChanged }) : undefined;
  const commit = publish
    ? (input: Parameters<SkillInstallOperations<Source>["commitSkillInstall"]>[0]) =>
      publishSkillInstall({ ...input, publish, onChanged: optional.onChanged })
    : workspace?.commitSkillInstall;
  // JavaScript callers can omit both persistence paths despite the overloads.
  if (!commit) throw new SkillInputError({ message: "A skill publisher or workspace layout is required." });
  const operations: SkillInstallOperations<Source> = {
    prepareSkillInstall: input => prepareSkillInstall({ input, deps }, optional.bundle),
    async installSkill(input) {
      return operations.commitSkillInstall({ workspaceId: input.workspaceId, prepared: await operations.prepareSkillInstall(input) });
    },
    async commitSkillInstall(input) {
      // Apply host policy to both direct installs and commits of prepared bundles.
      if (await optional.checkCompatibility?.(input) === false) {
        throw new SkillInputError({ message: "Skill is incompatible with the host." });
      }
      return commit(input);
    },
  };
  return { ...workspace, ...operations };
}

async function publishSkillInstall<Source extends object>({ workspaceId, prepared, publish, onChanged }: {
  workspaceId: string;
  prepared: PreparedSkillInstall<Source>;
  publish: NonNullable<SkillInstallerOptions<Source>["publish"]>;
  onChanged: OnChanged | undefined;
}): Promise<ManagedSkill<Source>> {
  const { toolId, name, description, source, files } = prepared;
  const managed = { toolId, name, description, source, enabled: true, ...installMetadata(prepared) };
  await publish({ ...managed, workspaceId, files });
  await onChanged?.({ workspaceId, toolId });
  return managed;
}

function installMetadata({ frontmatter, requestedTools }: SkillInstallMetadata): SkillInstallMetadata {
  return { ...(frontmatter && { frontmatter }), ...(requestedTools && { requestedTools }) };
}

/** Validate before writes; publish via rename, with instance-local queues keyed by resolved root.
 * Cross-process exclusivity remains the host filesystem/layout adapter's responsibility.
 */
function workspaceInstaller<Source extends object>({ deps, onChanged }: { deps: SkillInstallDeps<Source>; onChanged: OnChanged | undefined }) {
  const env: InstallerEnv<Source> = { deps, onChanged, queues: new Map() };
  return {
    listManagedSkills: (required: { workspaceId: string }) => listManagedSkills({ env, required }),
    commitSkillInstall: (input: Parameters<SkillInstaller<Source>["commitSkillInstall"]>[0]) => commitSkillInstall({ env, input }),
    setSkillEnabled: (input: Parameters<SkillInstaller<Source>["setSkillEnabled"]>[0]) => setSkillEnabled({ env, input }),
    uninstallSkill: (input: Parameters<SkillInstaller<Source>["uninstallSkill"]>[0]) => uninstallSkill({ env, input }),
  };
}

function containedDirectory(root: string, directory: string): string {
  if (!directory || directory === "." || directory === ".." || hasSeparatorOrNul({ value: directory })) throw new SkillInputError({ message: "Skill directory must be one safe segment." });
  return path.join(root, directory);
}
