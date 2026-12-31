import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ToolInputError } from "@jini-ai/core";
import { buildRegistrations } from "../install-tool.js";
import { SKILLS_CHECK_UPDATE_TOOL_ID, SKILLS_UPDATE_TOOL_ID } from "../update-tool.js";
import { createNodeSkillFilesystem, type SkillFilesystemPort } from "../../install/index.js";
import { resolveSkillLayout, type SkillSiteHost } from "../layout.js";
import { applySkillUpdate, checkSkillUpdate, installSkill, listManagedSkills, setSkillEnabled } from "../install-service.js";

/** Updating a GitHub skill: GitHub is a fake with two commits of one repository, the files are real. */

const WORKSPACE_ID = "workspace-local";
const OLD = "a".repeat(40), NEW = "c".repeat(40);
const URL_ = "https://github.com/acme/skills";
const skillMd = (body: string, name = "responder") => `---\nname: ${name}\ndescription: Respond to outages.\n---\n${body}\n`;
const blob = (text: string) => createHash("sha1").update(`blob ${Buffer.byteLength(text)}\0${text}`).digest("hex");

const made: string[] = [];
afterEach(async () => { for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true }); });

function github() {
  const commits: Record<string, Record<string, string>> = {
    [OLD]: { "SKILL.md": skillMd("Check ownership."), "references/gone.md": "old\n" },
    [NEW]: { "SKILL.md": skillMd("Check ownership first."), "references/new.md": "new\n" },
  };
  const repo = { head: OLD, commits };
  const fetch: typeof globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    const route = url.pathname.replace("/repos/acme/skills/", "");
    if (route === "commits") return Response.json([{ sha: repo.head }]);
    if (route.startsWith("commits/")) return Response.json({ sha: route.endsWith("HEAD") ? repo.head : route.slice("commits/".length) });
    if (route.startsWith("git/trees/")) {
      const files = commits[route.slice("git/trees/".length)]!;
      return Response.json({ truncated: false, tree: Object.entries(files).map(([file, text]) => ({ path: file, type: "blob", mode: "100644", sha: blob(text), size: Buffer.byteLength(text) })) });
    }
    const text = Object.values(commits).flatMap(Object.values).find(value => route === `git/blobs/${blob(value)}`)!;
    return Response.json({ encoding: "base64", content: Buffer.from(text).toString("base64") });
  };
  return { repo, fetchImpl: fetch };
}

async function site({ filesystem = createNodeSkillFilesystem({}) }: { filesystem?: SkillFilesystemPort } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "jini-skill-update-"));
  made.push(dir);
  const host: SkillSiteHost = {
    overrideEnvVar: "ACME_SKILLS_DIR", legacyStateFileNames: [], processEnv: () => ({}), resolveSiteRoot: ({ cwd }) => cwd,
    filesystem, archiveReader: { open: async () => { throw new Error("unused"); } },
    yamlReader: { read: ({ yaml }) => ({ name: /^name: (.*)$/m.exec(yaml)?.[1], description: /^description: (.*)$/m.exec(yaml)?.[1] }) },
    readFrontmatterField: ({ markdown, key }) => new RegExp(`^${key}: (.*)$`, "m").exec(markdown)?.[1],
    createFileReader: () => ({ read: async () => ({ text: "", files: [] }) }),
    installers: new Map(), requireToolPermission: async () => {}, reportLifecycleEvent: () => {}, reportSkippedFolder: () => {},
  };
  const skillLayout = resolveSkillLayout({ env: { ACME_SKILLS_DIR: path.join(dir, "skills") }, host });
  const context = { workspaceId: WORKSPACE_ID, skillLayout, siteBinding: { dir } };
  const source = github();
  const skill = await installSkill({ ...context, githubUrl: URL_ }, source);
  const installed = path.join(skillLayout.forWorkspace({ workspaceId: WORKSPACE_ID }).root, "responder");
  return { ...source, dir, context, target: { ...context, toolId: skill.toolId }, installed };
}

const read = (folder: string, file: string) => readFile(path.join(folder, file), "utf8");

describe("skill update from GitHub", () => {
  it("reports nothing to apply while the source has not moved, and sees the person's own edit", async () => {
    const f = await site();
    await expect(checkSkillUpdate(f.target, f)).resolves.toEqual({ updateAvailable: false, commit: OLD, installedCommit: OLD, locallyEdited: false, changes: [] });
    await writeFile(path.join(f.installed, "notes.md"), "mine\n");
    await expect(checkSkillUpdate(f.target, f)).resolves.toMatchObject({ updateAvailable: false, locallyEdited: true, changes: [{ path: "notes.md", change: "removed" }] });
  });

  it("returns the changes file by file without touching the installed copy", async () => {
    const f = await site();
    f.repo.head = NEW;
    const check = await checkSkillUpdate(f.target, f);
    expect(check).toMatchObject({ updateAvailable: true, commit: NEW, installedCommit: OLD, locallyEdited: false });
    expect(check.changes.map(({ path: file, change }) => [file, change])).toEqual([["SKILL.md", "changed"], ["references/gone.md", "removed"], ["references/new.md", "added"]]);
    expect(check.changes[0]!.diff).toContain("-Check ownership.\n+Check ownership first.");
    await expect(read(f.installed, "SKILL.md")).resolves.toBe(skillMd("Check ownership."));
  });

  it("applies the checked commit, keeping the skill disabled when it was", async () => {
    const f = await site();
    await setSkillEnabled({ ...f.target, enabled: false });
    f.repo.head = NEW;
    await expect(applySkillUpdate({ ...f.target, commit: NEW }, f)).resolves.toEqual({ workspaceId: WORKSPACE_ID, toolId: f.target.toolId, commit: NEW, updated: true });
    await expect(read(f.installed, "references/new.md")).resolves.toBe("new\n");
    await expect(read(f.installed, "references/gone.md")).rejects.toThrow("ENOENT");
    // Nothing was edited, so no copy of the old folder stays behind.
    await expect(readdir(path.join(f.context.skillLayout.root, ".staging"))).resolves.toEqual([]);
    await expect(listManagedSkills(f.context)).resolves.toMatchObject([{ enabled: false, source: { githubUrl: URL_, commit: NEW } }]);
  });

  it.each([
    ["an edited file", (folder: string) => writeFile(path.join(folder, "SKILL.md"), skillMd("My own rule."))],
    ["a file the person added", (folder: string) => writeFile(path.join(folder, "notes.md"), "mine\n")],
    ["a file the person deleted", (folder: string) => rm(path.join(folder, "references/gone.md"))],
  ])("keeps the old copy when it holds %s, outside the scanned folders", async (_name, edit) => {
    const f = await site();
    await edit(f.installed);
    const before = await read(f.installed, "SKILL.md");
    f.repo.head = NEW;
    const result = await applySkillUpdate({ ...f.target, commit: NEW }, f);
    await expect(read(result.previousCopy!, "SKILL.md")).resolves.toBe(before);
    await expect(read(f.installed, "SKILL.md")).resolves.toBe(skillMd("Check ownership first."));
    await expect(listManagedSkills(f.context)).resolves.toHaveLength(1);
    expect(path.relative(f.context.skillLayout.forWorkspace({ workspaceId: WORKSPACE_ID }).root, result.previousCopy!)).toMatch(/^\.\./);
    // A later update leaves the kept copy where it is.
    f.repo.head = OLD;
    await applySkillUpdate({ ...f.target, commit: OLD }, f);
    await expect(read(result.previousCopy!, "SKILL.md")).resolves.toBe(before);
  });

  it("keeps the old copy when it cannot be compared with what was installed", async () => {
    const f = await site();
    f.repo.head = NEW;
    const fetchImpl: typeof fetch = async (input, init) => String(input).includes(`git/trees/${OLD}`)
      ? new Response("gone", { status: 404 }) : f.fetchImpl(input, init);
    const result = await applySkillUpdate({ ...f.target, commit: NEW }, { fetchImpl });
    await expect(read(result.previousCopy!, "references/gone.md")).resolves.toBe("old\n");
  });

  it.each([
    ["a commit that was not the one checked", (f: Awaited<ReturnType<typeof site>>) => { f.repo.head = "d".repeat(40); }, "changed since that check"],
    ["an update that fails validation", (f: Awaited<ReturnType<typeof site>>) => { f.repo.commits[NEW]!["SKILL.md"] = "no frontmatter"; }, "frontmatter"],
    ["an update that renames the skill", (f: Awaited<ReturnType<typeof site>>) => { f.repo.commits[NEW]!["SKILL.md"] = skillMd("x", "other"); }, "renames the skill"],
  ])("leaves the installed skill as it was on %s", async (_name, break_, message) => {
    const f = await site();
    f.repo.head = NEW;
    break_(f);
    await expect(applySkillUpdate({ ...f.target, commit: NEW }, f)).rejects.toThrow(message);
    await expect(read(f.installed, "SKILL.md")).resolves.toBe(skillMd("Check ownership."));
    await expect(read(f.installed, "references/gone.md")).resolves.toBe("old\n");
  });

  it("puts the old copy back when swapping the new one in fails", async () => {
    const real = createNodeSkillFilesystem({});
    let failSwap = false;
    const f = await site({ filesystem: { ...real, rename: async (move) => {
      if (failSwap && path.basename(move.from).startsWith("skill-")) throw new Error("disk full");
      await real.rename(move);
    } } });
    f.repo.head = NEW;
    failSwap = true;
    await expect(applySkillUpdate({ ...f.target, commit: NEW }, f)).rejects.toThrow("disk full");
    await expect(read(f.installed, "references/gone.md")).resolves.toBe("old\n");
    await expect(readdir(path.join(f.context.skillLayout.root, ".staging"))).resolves.toEqual([]);
  });
});

describe("skill update tools", () => {
  it("check then update through the registered tools", async () => {
    const f = await site();
    f.repo.head = NEW;
    const registrations = buildRegistrations({ ...f.context, authorize: async () => ({ allowed: true, reason: "test" }), skillFetch: f.fetchImpl });
    const run = (id: string, input: unknown) => registrations.find(entry => entry.descriptor.id === id)!.handler(
      { executionId: "e", principal: { id: "p" }, run: { id: "r" }, input, signal: new AbortController().signal });
    await expect(run(SKILLS_CHECK_UPDATE_TOOL_ID, { toolId: f.target.toolId })).resolves.toMatchObject({ updateAvailable: true, commit: NEW });
    await expect(run(SKILLS_UPDATE_TOOL_ID, { toolId: f.target.toolId })).rejects.toBeInstanceOf(ToolInputError);
    await expect(run(SKILLS_UPDATE_TOOL_ID, { toolId: f.target.toolId, commit: NEW })).resolves.toMatchObject({ updated: true });
  });
});
