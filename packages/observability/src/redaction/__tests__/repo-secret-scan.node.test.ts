import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { createRepoSecretCheck, scanRepoForSecrets, scanGitHistoryForSecrets } from "../repo-secret-scan.node.js";

it("skips directories and oversized files but scans a regular file exactly at the byte cap", () => {
  const secret = "ghp_" + "B".repeat(36);
  const reads: string[] = [];
  const stats: string[] = [];
  const runner: Parameters<typeof scanRepoForSecrets>[0]["runner"] = (args, options) => {
    expect(args).toEqual(["ls-files", "-z"]);
    expect(options).toEqual({ cwd: "/synthetic", encoding: "utf8" });
    return "directory.txt\0oversized.txt\0boundary.txt\0";
  };
  const violations = scanRepoForSecrets({ repoRoot: "/synthetic", runner,
    policy: { selectPath: () => true, maxScanBytes: secret.length, isAllowlisted: () => false },
    fs: {
      statSync(file) {
        stats.push(file);
        if (file === "/synthetic/directory.txt") return { size: 1, isFile: () => false };
        if (file === "/synthetic/oversized.txt") return { size: secret.length + 1, isFile: () => true };
        if (file === "/synthetic/boundary.txt") return { size: secret.length, isFile: () => true };
        throw new Error(`Unexpected stat: ${file}`);
      },
      readFileSync(file) {
        reads.push(file);
        if (file !== "/synthetic/boundary.txt") throw new Error(`Unexpected read: ${file}`);
        return Buffer.from(secret);
      },
    },
  });
  expect(stats).toEqual(["/synthetic/directory.txt", "/synthetic/oversized.txt", "/synthetic/boundary.txt"]);
  expect(reads).toEqual(["/synthetic/boundary.txt"]);
  expect(violations).toEqual([
    { file: "boundary.txt", patternName: "GitHub personal access token (classic, ghp_)", line: 1 },
  ]);
});

// A partial duplicate header must not erase the finding from its earlier complete record.
it.each(["unterminated header", "first blob\n"])(
  "retains earlier findings when historical batch output ends with %j", brokenRecord => {
    const secret = "ghp_" + "C".repeat(36);
    const text = `first\n${secret}`;
    const calls: unknown[] = [];
    const runner: Parameters<typeof scanGitHistoryForSecrets>[0]["runner"] = (args, options) => {
      calls.push({ args, options });
      if (args[0] === "log") return "first.txt\0second.txt\0";
      if (args[0] === "rev-list") return "first first.txt\nsecond second.txt\n";
      if (args[1] === "--batch-check=%(objectname) %(objecttype)") return "first blob\nsecond blob\n";
      if (args[1] === "--batch") return `first blob ${text.length}\n${text}\n${brokenRecord}`;
      throw new Error(`Unexpected Git request: ${args.join(" ")}`);
    };
    expect(scanGitHistoryForSecrets({ repoRoot: "/synthetic", runner,
      policy: { selectPath: () => true, maxScanBytes: 1024, isAllowlisted: () => false },
    })).toEqual([
      { file: "first.txt", patternName: "GitHub personal access token (classic, ghp_)", line: 2 },
    ]);
    expect(calls).toEqual([
      { args: ["log", "--all", "-m", "--no-renames", "--format=", "--name-only", "-z"], options: { cwd: "/synthetic", encoding: "utf8", maxBuffer: 256 * 1024 * 1024 } },
      { args: ["rev-list", "--objects", "--all"], options: { cwd: "/synthetic", encoding: "utf8", maxBuffer: 256 * 1024 * 1024 } },
      { args: ["cat-file", "--batch-check=%(objectname) %(objecttype)"], options: { cwd: "/synthetic", encoding: "utf8", input: "first\nsecond\n", maxBuffer: 256 * 1024 * 1024 } },
      { args: ["cat-file", "--batch"], options: { cwd: "/synthetic", encoding: "latin1", input: "first\nsecond\n", maxBuffer: 512 * 1024 * 1024 } },
    ]);
  },
);

it("scans synthetic tracked/history bytes with the same findings and redaction", () => {
  const secret = "ghp_" + "A".repeat(36);
  let text = "safe";
  const policy = { selectPath: () => true, maxScanBytes: 1024, isAllowlisted: () => false };
  const runner: Parameters<typeof scanRepoForSecrets>[0]["runner"] = (args) => {
    if (args[0] === "ls-files") return "file.txt\0";
    if (args[0] === "log") return "file.txt\0";
    if (args[0] === "rev-list") return "sha file.txt\n";
    return args[1] === "--batch" ? `sha blob ${text.length}\n${text}\n` : "sha blob\n";
  };
  const required = { repoRoot: "/synthetic", runner, policy, fs: { statSync: () => ({ size: text.length, isFile: () => true }), readFileSync: () => Buffer.from(text) } };
  expect(scanRepoForSecrets(required)).toEqual([]);
  expect(scanGitHistoryForSecrets(required)).toEqual([]);
  text = `first\n${secret}`;
  const tracked = scanRepoForSecrets(required);
  expect(tracked).toEqual([{ file: "file.txt", patternName: "GitHub personal access token (classic, ghp_)", line: 2 }]);
  expect(scanGitHistoryForSecrets(required)).toEqual(tracked);
  expect(JSON.stringify(tracked)).not.toContain(secret);
});

it("reports a clean repository when a tracked file disappeared from the working tree", () => {
  const repoRoot = "/synthetic";
  const runner: Parameters<typeof scanRepoForSecrets>[0]["runner"] = (args, options) => {
    expect(options.cwd).toBe(repoRoot);
    expect(options.encoding).toBe("utf8");
    if (args[0] === "ls-files") {
      expect(args).toEqual(["ls-files", "-z"]);
      return "gone.txt\0safe.txt\0";
    }
    if (args[0] === "log") return "";
    if (args[0] === "rev-list") {
      expect(args).toEqual(["rev-list", "--objects", "--all"]);
      return "";
    }
    throw new Error(`Unexpected Git request: ${args.join(" ")}`);
  };
  const readFileSync = vi.fn((file: string) => {
    if (file !== "/synthetic/safe.txt") throw new Error(`Unexpected read: ${file}`);
    return Buffer.from("no credentials");
  });
  const stdout = vi.fn(), stderr = vi.fn();
  const check = createRepoSecretCheck({ repoRoot, runner, fs: {
    statSync: file => {
      if (file === "/synthetic/gone.txt") throw Object.assign(new Error("missing"), { code: "ENOENT" });
      if (file !== "/synthetic/safe.txt") throw new Error(`Unexpected stat: ${file}`);
      return { size: 14, isFile: () => true };
    },
    readFileSync,
  }, skipExtensions: new Set(), maxScanBytes: 100, exemptions: [], stdout, stderr,
  copy: { clean: "No secrets found", tip: n => `Tip: ${n}`, history: n => `History: ${n}`, guidance: "Rotate credentials" } });
  expect(check.run({})).toBe(0);
  expect(stdout.mock.calls).toEqual([["No secrets found"]]);
  expect(stderr.mock.calls).toEqual([]);
  expect(readFileSync.mock.calls).toEqual([["/synthetic/safe.txt"]]);
});

it("reads history in smaller batches when one Git reply is too long for a string, with the same findings", () => {
  const secret = "ghp_" + "D".repeat(36);
  const shas = Array.from({ length: 450 }, (_, index) => `sha${index}`);
  const blobs: Record<string, string> = { sha1: secret, sha449: secret };
  const runner: Parameters<typeof scanGitHistoryForSecrets>[0]["runner"] = (args, options) => {
    if (args[0] === "log") return "";
    if (args[0] === "rev-list") return shas.map(sha => `${sha} ${sha}.txt\n`).join("");
    if (args[1] === "-s") return "2048\n";
    if (args[1] !== "--batch") return shas.map(sha => `${sha} blob\n`).join("");
    const asked = (options.input ?? "").split("\n").filter(Boolean);
    // sha0 stands for a blob that alone cannot be read; it is also over the scan cap.
    if (asked.length > 3 || asked.includes("sha0")) throw Object.assign(new Error("too long"), { code: "ERR_STRING_TOO_LONG" });
    return asked.map(sha => `${sha} blob ${(blobs[sha] ?? "safe").length}\n${blobs[sha] ?? "safe"}\n`).join("");
  };
  const found = scanGitHistoryForSecrets({ repoRoot: "/synthetic", runner,
    policy: { selectPath: () => true, maxScanBytes: 1024, isAllowlisted: () => false },
  });
  expect(found.map(({ file }) => file)).toEqual(["sha1.txt", "sha449.txt"]);
});

// Real Git, because what it prints for one blob saved under two names is the point.
it("scans bytes saved under both a skipped and a scanned name, however Git lists them", () => {
  const repoRoot = mkdtempSync(path.join(tmpdir(), "secret-history-"));
  const runner: Parameters<typeof scanGitHistoryForSecrets>[0]["runner"] = (args, options) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args],
      { ...options, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
  const git = (...args: string[]) => runner(args, { cwd: repoRoot, encoding: "utf8" });
  const save = (name: string, content: string) => {
    writeFileSync(path.join(repoRoot, name), content);
    git("add", name);
    git("commit", "-q", "-m", name);
  };
  try {
    git("init", "-q");
    const secret = "ghp_" + "E".repeat(36);
    save("a.png", secret);
    save("b.txt", secret);
    save("only.png", "ghp_" + "F".repeat(36));
    git("rm", "-q", "a.png", "b.txt", "only.png");
    git("commit", "-q", "-m", "remove");
    expect(git("rev-list", "--objects", "--all")).not.toContain("b.txt");
    const found = scanGitHistoryForSecrets({ repoRoot, runner,
      policy: { selectPath: ({ file }) => !file.endsWith(".png"), maxScanBytes: 1024, isAllowlisted: () => false },
    });
    expect(found).toEqual([{ file: "b.txt", patternName: "GitHub personal access token (classic, ghp_)", line: 1 }]);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});
