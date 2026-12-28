import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { collectLogSource } from "../sources.js";
import type { DiagnosticsFilesystemPort } from "../ports.js";

// A host port can reject with any value; a non-Error failure is reported by its type only, so a thrown
// string (which may carry a secret or a path) never reaches the exported bundle.
describe("collectLogSource error normalization", () => {
  it("reports a thrown non-Error value by its type in the error field", async () => {
    const filesystem: DiagnosticsFilesystemPort = {
      readFile: async () => { throw "boom: a non-Error thrown value"; },
      readDirectory: async () => [],
      stat: async () => ({ isFile: true, mtimeMs: 0 }),
    };
    const collected = await collectLogSource({
      source: { name: "x.log", absolutePath: "/irrelevant/path.log", kind: "text" },
      filesystem,
    });
    expect(collected.content).toBeNull();
    expect(collected.bytes).toBe(0);
    expect(collected.error).toBe("string");
  });
});

it.each([
  ["runs/fixture/events.jsonl", "events.jsonl"],
  ["agent-cli-logs/fixture/native.log", "native.log"],
  ["logs/fixture.sqlite", "fixture.sqlite"],
])("omits local capture from %s before reading it", async (name, file) => {
  const filesystem: DiagnosticsFilesystemPort = {
    readFile: vi.fn(async () => Buffer.from("captured fixture text")),
    readDirectory: async () => [],
    stat: async () => ({ isFile: true, mtimeMs: 0 }),
  };
  const source = { name, absolutePath: resolve(file), kind: "text" } as const;
  await expect(collectLogSource({ source, filesystem })).resolves.toEqual({
    name, absolutePath: source.absolutePath, content: "Local capture omitted.\n", bytes: 0,
  });
  expect(filesystem.readFile).not.toHaveBeenCalled();
});
