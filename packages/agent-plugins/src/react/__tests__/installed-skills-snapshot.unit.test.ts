import { expect, test, vi } from "vitest";
import { createInstalledSkillsComposerCapabilitySource } from "../installed-skills-composer-source.js";

type Request = Parameters<typeof createInstalledSkillsComposerCapabilitySource>[0]["request"];

test("forced refresh supersedes older work and 304 preserves the last good snapshot", async () => {
  let resolveOlder: (value: unknown) => void = () => {};
  const older = new Promise<unknown>(resolve => { resolveOlder = resolve; });
  const request = vi.fn<Parameters<typeof createInstalledSkillsComposerCapabilitySource>[0]["request"]>();
  request.mockImplementationOnce(<T,>() => older as Promise<T>);
  request.mockImplementationOnce(async <T,>(_input: unknown, options: Parameters<Parameters<typeof createInstalledSkillsComposerCapabilitySource>[0]["request"]>[1]) => {
    options.onOk({ response: new Response(null, { headers: { ETag: "new" } }) });
    return { skills: [{ toolId: "new", name: "New", description: "summary", markdown: "private" }] } as T;
  });
  const reportFailure = vi.fn();
  const source = createInstalledSkillsComposerCapabilitySource({ request: <T,>(input: Parameters<Request>[0], options: Parameters<Request>[1]) => request(input, options) as Promise<T>, path: "/skills", isNotModified: error => error === "304", reportFailure });
  const stale = source.reload();
  const fresh = await source.reload({}, { force: true });
  resolveOlder({ skills: [{ toolId: "old", name: "Old", description: "summary" }] });
  await stale;
  expect(await source.list()).toBe(fresh);
  expect(fresh[0]?.item.id).toBe("installed-skill:new");
  expect(JSON.stringify(fresh)).not.toContain("private");
  request.mockRejectedValueOnce("304");
  expect(await source.reload()).toBe(fresh);
  expect(request).toHaveBeenLastCalledWith({ path: "/skills", method: "GET" }, { headers: { "If-None-Match": "new" }, onOk: expect.any(Function) });
  request.mockResolvedValueOnce({ skills: "invalid" });
  expect(await source.reload()).toBe(fresh);
  expect(reportFailure).toHaveBeenCalledTimes(1);
  request.mockRejectedValueOnce(Object.assign(new Error("aborted"), { name: "AbortError" }));
  expect(await source.reload()).toBe(fresh);
  expect(reportFailure).toHaveBeenCalledTimes(1);
});

test("an initial listing failure reports the original problem and a later list can recover", async () => {
  const problem = new Error("skill index temporarily unavailable");
  const request = vi.fn<Request>();
  const reportFailure = vi.fn();
  request.mockRejectedValueOnce(problem);
  request.mockResolvedValueOnce({ skills: [{ toolId: "repair", name: "Repair", description: "Restore the workspace" }] });
  const source = createInstalledSkillsComposerCapabilitySource({
    request: <T,>(input: Parameters<Request>[0], options: Parameters<Request>[1]) => request(input, options) as Promise<T>,
    path: "/tenant/skills", isNotModified: () => false, reportFailure,
  });
  expect(await source.list()).toEqual([]);
  expect(reportFailure.mock.calls).toEqual([[
    "[installed-skills-composer-source] installed-skills enumeration failed; falling back to the bundled catalog only", problem,
  ]]);
  const recovered = await source.list();
  expect(recovered.map(({ item }) => item.id)).toEqual(["installed-skill:repair"]);
  expect(await source.list()).toBe(recovered);
  expect(request.mock.calls.map(([input]) => input)).toEqual([
    { path: "/tenant/skills", method: "GET" }, { path: "/tenant/skills", method: "GET" },
  ]);
});

test("an opted-in caller receives the original failure and can list again", async () => {
  const failure = new Error("Skills unavailable");
  const request = vi.fn<Request>().mockRejectedValueOnce(failure).mockResolvedValueOnce({ skills: [] });
  const source = createInstalledSkillsComposerCapabilitySource({
    request: <T,>(input: Parameters<Request>[0], options: Parameters<Request>[1]) => request(input, options) as Promise<T>,
    path: "/skills", isNotModified: () => false, reportFailure: vi.fn(),
  });
  await expect(source.list({ throwOnFailure: true })).rejects.toBe(failure);
  await expect(source.list({ throwOnFailure: true })).resolves.toEqual([]);
  expect(request).toHaveBeenCalledTimes(2);
});

test("filters malformed and disabled summaries and resolves a chip to its installed tool", async () => {
  const request = vi.fn<Request>(async <T,>(_input: Parameters<Request>[0], options: Parameters<Request>[1]) => {
    options.onOk({ response: new Response(null) });
    return { skills: [null, "skill", {}, { toolId: 7, name: "Bad", description: "bad" },
      { toolId: "bad-name", name: 7, description: "bad" }, { toolId: "bad-description", name: "Bad" },
      { toolId: "off", name: "Off", description: "Hidden", enabled: false },
      { toolId: "repair-tool", name: "Repair", description: "Restore files" }] } as T;
  });
  const reportFailure = vi.fn();
  const source = createInstalledSkillsComposerCapabilitySource({
    request: <T,>(input: Parameters<Request>[0], options: Parameters<Request>[1]) => request(input, options) as Promise<T>, path: "/skills", isNotModified: () => false, reportFailure });
  const rows = await source.list();
  expect(rows.map(({ groupId, groupLabel, item }) => ({ groupId, groupLabel, item }))).toEqual([{
    groupId: "installed-skills", groupLabel: "Installed Skills",
    item: { id: "installed-skill:repair-tool", label: "Repair", description: "Restore files", kind: "skill",
      keywords: ["skill", "Repair"], insertText: "" },
  }]);
  expect(rows[0]!.resolve({ argument: "unrelated draft text" })).toEqual({ kind: "installed-skill", toolId: "repair-tool" });
  expect(reportFailure.mock.calls).toEqual([]);
  expect(request.mock.calls[0]?.[1].headers).toEqual({});
  expect((await source.reload()).map(row => row.item.id)).toEqual(["installed-skill:repair-tool"]);
  expect(request.mock.calls.map(([, options]) => options.headers)).toEqual([{}, {}]);
});

test("a successful response with the same ETag preserves row identity and sends the validator", async () => {
  const request = vi.fn<Request>();
  request.mockImplementationOnce(async <T,>(_input: Parameters<Request>[0], options: Parameters<Request>[1]) => {
    options.onOk({ response: new Response(null, { headers: { ETag: '"revision-1"' } }) });
    return { skills: [{ toolId: "stable", name: "Stable", description: "Original" }] } as T;
  });
  request.mockImplementationOnce(async <T,>(_input: Parameters<Request>[0], options: Parameters<Request>[1]) => {
    options.onOk({ response: new Response(null, { headers: { ETag: '"revision-1"' } }) });
    return { skills: [{ toolId: "changed", name: "Changed", description: "Must not replace the same revision" }] } as T;
  });
  const source = createInstalledSkillsComposerCapabilitySource({
    request: <T,>(input: Parameters<Request>[0], options: Parameters<Request>[1]) => request(input, options) as Promise<T>, path: "/skills", isNotModified: () => false, reportFailure: vi.fn() });
  const first = await source.list();
  expect(await source.reload()).toBe(first);
  expect(first.map(row => row.item.id)).toEqual(["installed-skill:stable"]);
  expect(request.mock.calls[1]?.[1].headers).toEqual({ "If-None-Match": '"revision-1"' });
});

test("a 304 without a cached snapshot reports failure and allows a later request to recover", async () => {
  const request = vi.fn<Request>().mockRejectedValueOnce("304").mockResolvedValueOnce({ skills: [] });
  const reportFailure = vi.fn();
  const source = createInstalledSkillsComposerCapabilitySource({
    request: <T,>(input: Parameters<Request>[0], options: Parameters<Request>[1]) => request(input, options) as Promise<T>, path: "/skills", isNotModified: error => error === "304", reportFailure });
  expect(await source.list()).toEqual([]);
  expect(reportFailure.mock.calls).toEqual([[
    "[installed-skills-composer-source] installed-skills enumeration failed; falling back to the bundled catalog only", "304",
  ]]);
  expect(await source.list()).toEqual([]);
  expect(request).toHaveBeenCalledTimes(2);
});

test("settling superseded work cannot clear the newer in-flight refresh", async () => {
  let finishOlder!: (body: unknown) => void;
  let finishNewer!: (body: unknown) => void;
  const older = new Promise<unknown>(resolve => { finishOlder = resolve; });
  const newer = new Promise<unknown>(resolve => { finishNewer = resolve; });
  const request = vi.fn<Request>().mockImplementationOnce(<T,>() => older as Promise<T>)
    .mockImplementationOnce(<T,>() => newer as Promise<T>);
  const source = createInstalledSkillsComposerCapabilitySource({
    request: <T,>(input: Parameters<Request>[0], options: Parameters<Request>[1]) => request(input, options) as Promise<T>, path: "/skills", isNotModified: () => false, reportFailure: vi.fn() });
  const stale = source.reload();
  expect(source.list()).toBe(stale);
  const current = source.reload({}, { force: true });
  finishOlder({ skills: [] });
  await stale;
  expect(source.reload()).toBe(current);
  expect(request).toHaveBeenCalledTimes(2);
  finishNewer({ skills: [{ toolId: "current", name: "Current", description: "Fresh" }] });
  expect((await current).map(row => row.item.id)).toEqual(["installed-skill:current"]);
  expect(await source.list()).toBe(await current);
});
