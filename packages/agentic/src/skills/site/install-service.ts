import type { SkillInstallInput as JiniSkillInstallInput } from "@jini-ai/core/contracts/site/skills-install";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createSkillInstaller, SKILL_STATE_FILE_NAME, prepareSkillInstall as prepare, createSkillFetchAdapter, type SkillInstaller, type PreparedSkillInstall, type SkillInstallDeps } from "../install/index.js";
import type { SkillLayout, SkillSiteHost } from "./layout.js";
import { loadInstalledSkillToolSources } from "./tool-registrations.js";
export interface SkillSiteContext { readonly skillLayout: SkillLayout; readonly siteBinding: { readonly dir: string } }
export type SkillInstallInput = JiniSkillInstallInput & SkillSiteContext;
// One shared installer per resolved root keeps concurrent host entry points on the same queue.
// The host owns the map (`SkillSiteHost.installers`), so the queue is instance state, not module state.
/** Preparation has no filesystem root; Jini only needs the decoding, fetch and validation ports. */
function preparationDependencies({ host }: { host: SkillSiteHost }, optional: { fetchImpl?: typeof fetch } = {}) {
  return { archiveReader: host.archiveReader, yamlReader: host.yamlReader, fetch: createSkillFetchAdapter({ fetch: optional.fetchImpl ?? fetch }),
    toolId: ({ name }: { name: string }) => `skill_${name.replace(/-/g, "_")}` };
}
/** Bind the Jini installer to the same layout and site used by request-time skill discovery. */
function dependencies(input: SkillSiteContext): SkillInstallDeps {
  const layout = input.skillLayout;
  const binding = input.siteBinding;
  return { ...preparationDependencies({ host: layout.host }), filesystem: layout.host.filesystem,
    ids: { next: () => randomUUID() },
    layout: { resolve: ({ workspaceId }) => ({ workspaceRoot: layout.forWorkspace({ workspaceId }).root, stagingRoot: path.join(layout.root, ".staging"), stateFileName: SKILL_STATE_FILE_NAME, legacyStateFileNames: layout.host.legacyStateFileNames }) },
    toolSourceLoader: { load: async (input, optional) => (await loadInstalledSkillToolSources({ ...input, ...optional, skillLayout: layout, siteBinding: binding })).map(source => {
      if (source.directory === undefined) throw new Error("Installed skill tool source has no directory");
      return { ...source, directory: source.directory };
    }) },
  };
}
/** Reuses the existing per-root installer queue; resolving a root never reads process state. */
function installer(input: SkillSiteContext, _optional = {}): SkillInstaller {
  const root = input.skillLayout.root;
  const installers = input.skillLayout.host.installers;
  let instance = installers.get(root);
  if (!instance) { instance = createSkillInstaller(dependencies(input)); installers.set(root, instance); }
  return instance;
}
/** Fetch/validate before approval; committing uses these exact bytes without a second fetch. */
export const prepareSkillInstall = (input: JiniSkillInstallInput & Pick<SkillSiteContext, "skillLayout">, optional: { fetchImpl?: typeof fetch } = {}) => prepare({ input, deps: preparationDependencies({ host: input.skillLayout.host }, optional) }, input.skillLayout.host.bundle);
export async function commitSkillInstall(input: SkillSiteContext & { workspaceId: string; prepared: PreparedSkillInstall }, _optional = {}) {
  const skill = await installer(input).commitSkillInstall(input);
  input.skillLayout.host.reportLifecycleEvent({ event: { kind: "installed", workspaceId: input.workspaceId, toolId: skill.toolId } });
  return skill;
}
export const installSkill = async (input: SkillInstallInput, optional: { fetchImpl?: typeof fetch } = {}) => commitSkillInstall({ ...input, workspaceId: input.workspaceId, prepared: await prepareSkillInstall(input, optional) });
export const listManagedSkills = (input: SkillSiteContext & { workspaceId: string }, _optional = {}) => installer(input).listManagedSkills(input);
export async function setSkillEnabled(input: SkillSiteContext & { workspaceId: string; toolId: string; enabled: boolean }, _optional = {}): Promise<void> {
  await installer(input).setSkillEnabled(input);
  input.skillLayout.host.reportLifecycleEvent({ event: { kind: "enabled-changed", workspaceId: input.workspaceId, toolId: input.toolId, enabled: input.enabled } });
}
export async function uninstallSkill(input: SkillSiteContext & { workspaceId: string; toolId: string }, _optional = {}): Promise<void> {
  await installer(input).uninstallSkill(input);
  input.skillLayout.host.reportLifecycleEvent({ event: { kind: "removed", workspaceId: input.workspaceId, toolId: input.toolId } });
}
/** `fetchImpl` is the test seam; without it the installer's own transport is used. */
const updateTransport = ({ fetchImpl }: { fetchImpl?: typeof fetch | undefined }) => (fetchImpl ? { fetch: createSkillFetchAdapter({ fetch: fetchImpl }) } : {});
export const checkSkillUpdate = (input: SkillSiteContext & { workspaceId: string; toolId: string }, optional: { fetchImpl?: typeof fetch } = {}) =>
  installer(input).checkSkillUpdate(input, updateTransport(optional));
export async function applySkillUpdate(input: SkillSiteContext & { workspaceId: string; toolId: string; commit: string }, optional: { fetchImpl?: typeof fetch } = {}) {
  const result = await installer(input).applySkillUpdate(input, updateTransport(optional));
  // An update is reported as an install of the new content, so hosts need no new event kind.
  input.skillLayout.host.reportLifecycleEvent({ event: { kind: "installed", workspaceId: input.workspaceId, toolId: input.toolId } });
  return result;
}
