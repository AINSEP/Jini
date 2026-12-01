import { describe, expect, it } from "vitest";

import { execFileBuffered } from "../shell.js";


describe("@jini-ai/platform — shell", () => {
  describe("execFileBuffered", () => {
    it("resolves ok:true with trimmed stdout on success", async () => {
      const result = await execFileBuffered(process.execPath, ["-e", "process.stdout.write('  hi  \\n')"]);
      expect(result).toEqual({ code: undefined, error: null, ok: true, stderr: "", stdout: "hi" });
    });

    it("resolves ok:false with the error and trimmed stderr on failure", async () => {
      const result = await execFileBuffered(process.execPath, [
        "-e",
        "process.stderr.write('boom'); process.exit(3)",
      ]);
      expect(result.ok).toBe(false);
      expect(result.stderr).toBe("boom");
      expect(result.error).toBeInstanceOf(Error);
      expect(result.code).toBe(3);
    });

    it("resolves ok:false with code undefined when execFile itself fails to spawn", async () => {
      const result = await execFileBuffered("this-command-does-not-exist-anywhere", []);
      expect(result.ok).toBe(false);
      expect(result.error).toBeInstanceOf(Error);
      expect(result.stdout).toBe("");
    });
  });
});
