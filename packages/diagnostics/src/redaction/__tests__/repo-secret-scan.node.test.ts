import { expect, it, vi } from "vitest";
import { createRepoSecretCheck, scanRepoForSecrets, scanGitHistoryForSecrets } from "../repo-secret-scan.node.js";

it("skips tracked directories and oversized files but scans a file exactly at the byte limit", () => {
  const text = "ghp_" + "A".repeat(36);
  const readFileSync = vi.fn((file: string) => {
    if (file !== "/synthetic/boundary.txt") throw new Error(`Unexpected read: ${file}`);
    return Buffer.from(text);
  });
  const violations = scanRepoForSecrets({ repoRoot: "/synthetic",
    runner: (args, options) => {
      expect(args).toEqual(["ls-files", "-z"]);
      expect(options).toEqual({ cwd: "/synthetic", encoding: "utf8" });
      return "folder\0large.txt\0boundary.txt\0";
    },
    fs: { readFileSync, statSync: file => ({
      size: file === "/synthetic/large.txt" ? text.length + 1 : text.length,
      isFile: () => file !== "/synthetic/folder",
    }) },
    policy: { selectPath: () => true, maxScanBytes: text.length, isAllowlisted: () => false },
  });
  expect(violations).toEqual([{ file: "boundary.txt", patternName: "GitHub personal access token (classic, ghp_)", line: 1 }]);
  expect(readFileSync.mock.calls).toEqual([["/synthetic/boundary.txt"]]);
});

it.each(['truncated-header', 'missing-size\n'])("retains earlier history findings when the Git batch ends with %j", tail => {
  const text = 'ghp_' + 'A'.repeat(36);
  const seen: string[][] = [];
  const runner: Parameters<typeof scanRepoForSecrets>[0]['runner'] = (args, options) => {
    seen.push([...args]);
    expect(options.cwd).toBe('/synthetic');
    if (args[0] === 'log') return 'first.txt\0second.txt\0';
    if (args[0] === 'rev-list') return 'first first.txt\nsecond second.txt\n';
    if (args[1] === '--batch-check=%(objectname) %(objecttype)') {
      expect(options.input).toBe('first\nsecond\n');
      return 'first blob\nsecond blob\n';
    }
    if (args[1] === '--batch') {
      expect(options.input).toBe('first\nsecond\n');
      expect(options.encoding).toBe('latin1');
      return `first blob ${text.length}\n${text}\n` + tail;
    }
    throw new Error(`Unexpected Git request: ${args.join(' ')}`);
  };
  const violations = scanGitHistoryForSecrets({ repoRoot: '/synthetic', runner,
    fs: { statSync: () => { throw new Error('history must not stat files'); }, readFileSync: () => { throw new Error('history must not read files'); } },
    policy: { selectPath: () => true, maxScanBytes: 1024, isAllowlisted: () => false },
  });
  expect(violations).toEqual([{ file: 'first.txt', patternName: 'GitHub personal access token (classic, ghp_)', line: 1 }]);
  expect(seen).toEqual([
    ['log', '--all', '-m', '--no-renames', '--format=', '--name-only', '-z'], ['rev-list', '--objects', '--all'],
    ['cat-file', '--batch-check=%(objectname) %(objecttype)'], ['cat-file', '--batch'],
  ]);
});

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
