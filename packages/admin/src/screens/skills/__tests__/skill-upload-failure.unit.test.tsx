// @vitest-environment jsdom
import { File as NativeFile } from "node:buffer";
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { AdminApiError } from "@jini-ai/core/admin-runtime";
import { useSkillInstall } from "@jini-ai/agentic/react/skills/use-skill-install.hooks";
import { prepareSkillUpload, SkillUploadFailure } from "../skill-upload.js";
import { skillFailure } from "../skill-failure.js";

const host = {
  ApiError: AdminApiError, redactionOptions: { exactSecrets: ["FILE_READ_CANARY"] },
  describeApiError: vi.fn(({ e, fallback }: { e: unknown; fallback: string }) => e instanceof AdminApiError ? e.message : fallback),
};

function browserFile({ name, size = 1 }: { name: string; size?: number }, _optional = {}): File {
  return Object.defineProperty(new NativeFile(["x"], name), "size", { value: size }) as unknown as File;
}

it.each([
  { files: [], key: "Choose up to 256 files, 8 MiB total." },
  { files: Array.from({ length: 257 }, () => browserFile({ name: "SKILL.md" })), key: "Choose up to 256 files, 8 MiB total." },
  { files: [browserFile({ name: "SKILL.md", size: 8 * 1024 * 1024 + 1 })], key: "Choose up to 256 files, 8 MiB total." },
  { files: [browserFile({ name: "notes.txt" })], key: "Choose a skill folder, ZIP, or SKILL.md." },
])("translates the typed selection guidance: $key", async ({ files, key }) => {
  const error: unknown = await prepareSkillUpload({ files }).catch((failure: unknown) => failure);
  expect(error).toBeInstanceOf(SkillUploadFailure);
  expect(error).toMatchObject({ messageKey: key });
  host.describeApiError.mockClear();
  const failure = skillFailure({ ...host, error, message: "Could not read skill.", t: value => `translated:${value}` });
  expect(failure.message).toBe(`translated:${key}`);
  expect(failure.action).toBe("translated:Reload skills before trying the change again.");
  expect(host.describeApiError).not.toHaveBeenCalled();
});

it.each(["SKILL.md", "skill.zip"])("keeps the %s read cause private and translates only the fixed key", async name => {
  const cause = new Error("password=FILE_READ_CANARY");
  const file = Object.assign(browserFile({ name }), { arrayBuffer: async () => { throw cause; } });
  const error: unknown = await prepareSkillUpload({ files: [file] }).catch((failure: unknown) => failure);
  expect(error).toBeInstanceOf(SkillUploadFailure);
  expect(error).toMatchObject({ messageKey: "Could not read skill files.", cause });
  const failure = skillFailure({ ...host, error, message: "Could not read skill.", t: key => `translated:${key}` });
  expect(failure.message).toBe("translated:Could not read skill files.");
  expect(failure.copyText).toContain("Could not read skill files.");
  expect(failure.copyText).not.toContain("FILE_READ_CANARY");
  expect(cause.message).toBe("password=FILE_READ_CANARY");
});

it.each([
  new Error("Could not read skill files."),
  new Error("Choose up to 256 files, 8 MiB total."),
  new Error("password=FILE_READ_CANARY"),
  { messageKey: "Could not read skill files." },
  "reader unavailable",
])("keeps untyped failures behind the safe fallback: %j", error => {
  const failure = skillFailure({ ...host, error, message: "Could not read skill.", t: key => key });
  expect(failure.message).toBe("Could not read skill.");
  expect(failure.copyText).not.toContain("FILE_READ_CANARY");
});

it("preserves API diagnostics and their incident ID through the existing host boundary", () => {
  const error = new AdminApiError({ message: "Archive refused", status: 400 }, { body: { errorId: "incident-1" } });
  const failure = skillFailure({ ...host, error, message: "Could not install skill.", t: key => key });
  expect(failure.message).toBe("Archive refused");
  expect(failure.errorId).toBe("incident-1");
});

it("shows empty-selection guidance, keeps no proposal, and clears the error on a new proposal", async () => {
  const installSkill = vi.fn(async () => {});
  const describeFailure: Parameters<typeof useSkillInstall>[0]["describeFailure"] = required => skillFailure({ ...host, ...required });
  const { result } = renderHook(() => useSkillInstall({ installSkill, prepareSkillUpload, describeFailure }));
  await act(async () => { await result.current.proposeFiles([]); });
  expect(result.current.error).toBe("Choose up to 256 files, 8 MiB total.");
  expect(result.current.pending).toBeNull();
  const proposal = { githubUrl: "https://github.com/example/skill" };
  act(() => result.current.propose(proposal));
  expect(result.current.error).toBeNull();
  expect(result.current.pending).toEqual(proposal);
  expect(installSkill).not.toHaveBeenCalled();
});

it("keeps a rejected read's original cause on the install controller without an install", async () => {
  const cause = new Error("password=FILE_READ_CANARY");
  const file = Object.assign(browserFile({ name: "SKILL.md" }), { arrayBuffer: async () => { throw cause; } });
  const installSkill = vi.fn(async () => {});
  const describeFailure: Parameters<typeof useSkillInstall>[0]["describeFailure"] = required => skillFailure({ ...host, ...required });
  const { result } = renderHook(() => useSkillInstall({ installSkill, prepareSkillUpload, describeFailure }));
  await act(async () => { await result.current.proposeFiles([file]); });
  expect(result.current.error).toBe("Could not read skill files.");
  expect(result.current.cause).toMatchObject({ cause });
  expect(result.current.pending).toBeNull();
  expect(installSkill).not.toHaveBeenCalled();
});

it("copies the time a rejected read or install was caught, not the time it is rendered", async () => {
  let at = "2026-03-04T05:06:07.000Z";
  const now = () => new Date(at);
  const file = Object.assign(browserFile({ name: "SKILL.md" }), { arrayBuffer: async () => { throw new Error("unreadable"); } });
  const describeFailure = vi.fn((required: Parameters<Parameters<typeof useSkillInstall>[0]["describeFailure"]>[0]) => skillFailure({ ...host, ...required }));
  const installSkill = vi.fn(async () => { throw new Error("refused"); });
  const { result } = renderHook(() => useSkillInstall({ installSkill, prepareSkillUpload, describeFailure }, { now }));
  expect(result.current).not.toHaveProperty("failedAt");
  await act(async () => { await result.current.proposeFiles([file]); });
  expect(result.current.failedAt).toBe(at);
  expect(describeFailure.mock.results.at(-1)!.value.copyText).toContain(`Time: ${at}`);
  at = "2026-03-05T00:00:00.000Z";
  act(() => result.current.propose({ githubUrl: "https://github.com/example/skill" }));
  await act(async () => { await result.current.confirm(); });
  expect(result.current.failedAt).toBe(at);
  expect(describeFailure.mock.results.at(-1)!.value.copyText).toContain(`Time: ${at}`);
  act(() => result.current.fail("Refused by the host."));
  expect(result.current.failedAt).toBe(at);
});

it("adds no time to a skills failure when none was caught", () => {
  expect(skillFailure({ ...host, error: new Error("x"), message: "Could not load skills.", t: key => key }).copyText).not.toContain("Time:");
});
