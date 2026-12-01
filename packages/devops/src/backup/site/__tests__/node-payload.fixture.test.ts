import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { nodePayloadFs } from "./node-payload.fixture.js";

test("the payload filesystem moves the original bytes and distinguishes symlinks from directories", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "payload-ports-"));
  t.onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "source.zip");
  const target = path.join(root, "target.zip");
  const link = path.join(root, "link");
  fs.writeFileSync(source, "original archive bytes");
  fs.symlinkSync(root, link);
  const ports = nodePayloadFs({});
  expect(ports.kind({ file: link })).toBe("other");
  expect(ports.kind({ file: root })).toBe("directory");
  expect(ports.kind({ file: source })).toBe("file");
  ports.rename({ from: source, to: target });
  expect(ports.kind({ file: source })).toBe("missing");
  expect(ports.kind({ file: target })).toBe("file");
  expect(fs.readFileSync(target, "utf8")).toBe("original archive bytes");
});
