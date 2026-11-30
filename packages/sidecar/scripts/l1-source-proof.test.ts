import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  mutateL1Registration, runL1SourceProof, validateL1Pair,
  type ProofCommand, type ProofProcessResult,
} from "./l1-source-proof.ts";

const roots: string[] = [];
const fixed = "entry.server.onExit({ listener: (exit) => this.handleExit({ key, entry, exit }) });";
const broken = "entry.server.onExit((exit: ChildExit) => this.handleExit({ key, entry, exit }));";
const cases = [
  ["child-entries.test.ts", "a crashed child stops being reported as live — the plain Map keeps it forever"],
  ["child-entries.test.ts", "an exit that already happened before the entry was stored is still seen"],
  ["child-exit-signal.test.ts", "the repaired entry store observes synchronous replay through the real subscription shape"],
  ["l1-proof.test.ts", "L1 proof checks crashes, synchronous replay, deliberate stops, replacement and restart"],
] as const;
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function scratch() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "l1-source-test-")));
  roots.push(root);
  return root;
}

function report({ red = false } = {}) {
  return { success: !red, testResults: cases.map(([file, name]) => ({
    name: `/disposable/${file}`, status: red ? "failed" : "passed", message: "",
    assertionResults: [{ fullName: name, status: red ? "failed" : "passed",
      failureMessages: red ? ["TypeError: listener is not a function\n at child-entries.ts:126"] : [] }],
  })) };
}

test("source mutation changes only the repaired subscription and rejects missing or duplicate matches", () => {
  expect(mutateL1Registration({ source: `before\n${fixed}\nafter` })).toBe(`before\n${broken}\nafter`);
  expect(() => mutateL1Registration({ source: broken })).toThrow("exactly one repaired subscription");
  expect(() => mutateL1Registration({ source: `${fixed}\n${fixed}` })).toThrow("exactly one repaired subscription");
});

test("paired evidence requires real listener failures in all four L1 regressions", () => {
  expect(validateL1Pair({ green: report(), red: report({ red: true }), greenExit: 0, redExit: 1 }))
    .toEqual({ tests: 4, regressions: cases.map(([, name]) => name) });
});

test("paired evidence refuses import failures masquerading as a red control", () => {
  const red = report({ red: true });
  for (const suite of red.testResults) suite.assertionResults[0]!.failureMessages = ["Cannot find module private/dependency"];
  expect(() => validateL1Pair({ green: report(), red, greenExit: 0, redExit: 1 }))
    .toThrow("historical listener failure");
  expect(() => validateL1Pair({ green: report(), red: { success: false, testResults: [] }, greenExit: 0, redExit: 1 }))
    .toThrow("same tests");
});

test("paired evidence refuses lost tests, skipped tests, unrelated failures and a zero red exit", () => {
  const missing = report({ red: true }); missing.testResults.pop();
  expect(() => validateL1Pair({ green: report(), red: missing, greenExit: 0, redExit: 1 })).toThrow("same tests");
  const skipped = report(); skipped.testResults[0]!.assertionResults[0]!.status = "pending";
  expect(() => validateL1Pair({ green: skipped, red: report({ red: true }), greenExit: 0, redExit: 1 })).toThrow("green tests");
  expect(() => validateL1Pair({ green: report(), red: report({ red: true }), greenExit: 0, redExit: 0 })).toThrow("exit codes");
  expect(() => validateL1Pair({ green: report(), red: { success: false, testResults: "broken" }, greenExit: 0, redExit: 1 }))
    .toThrow("Vitest JSON");
  const unrelated = report({ red: true });
  unrelated.testResults.push({ name: "/disposable/l1-proof.test.ts", status: "failed", message: "",
    assertionResults: [{ fullName: "another case", status: "failed", failureMessages: ["AssertionError: unrelated defect"] }] });
  const green = report();
  green.testResults.push({ name: "/disposable/l1-proof.test.ts", status: "passed", message: "",
    assertionResults: [{ fullName: "another case", status: "passed", failureMessages: [] }] });
  expect(() => validateL1Pair({ green, red: unrelated, greenExit: 0, redExit: 1 })).toThrow("unrelated");
});

test("paired evidence accepts assertion-wrapped listener failures alongside the four direct regressions", () => {
  const green = report(); const red = report({ red: true });
  green.testResults[0]!.assertionResults.push({ fullName: "future-only negative control", status: "passed", failureMessages: [] });
  red.testResults[0]!.assertionResults.push({ fullName: "future-only negative control", status: "failed",
    failureMessages: ["AssertionError: expected [Function] to throw error including 'L1: replay' but got 'listener is not a function'"] });
  expect(validateL1Pair({ green, red, greenExit: 0, redExit: 1 }).tests).toBe(5);
});

test("paired evidence refuses suite errors even when all expected assertion records exist", () => {
  const red = report({ red: true });
  red.testResults.push({ name: "/disposable/setup.test.ts", status: "failed", message: "Cannot load dependency", assertionResults: [] });
  expect(() => validateL1Pair({ green: report(), red, greenExit: 0, redExit: 1 })).toThrow("suite error");
});

test("paired evidence accepts an indexed missing callback only in the existing repeated-notification fixture", () => {
  const green = report(); const red = report({ red: true });
  const name = "repeated notifications report the original entry only once";
  green.testResults[0]!.assertionResults.push({ fullName: name, status: "passed", failureMessages: [] });
  red.testResults[0]!.assertionResults.push({ fullName: name, status: "failed",
    failureMessages: ["TypeError: callbacks[0] is not a function\n at child-entries.test.ts:178"] });
  expect(validateL1Pair({ green, red, greenExit: 0, redExit: 1 }).tests).toBe(5);
  green.testResults[0]!.assertionResults[1]!.fullName = "an unrelated callback";
  red.testResults[0]!.assertionResults[1]!.fullName = "an unrelated callback";
  expect(() => validateL1Pair({ green, red, greenExit: 0, redExit: 1 })).toThrow("unrelated");
});

function fixture() {
  const repoRoot = scratch();
  const packageRoot = path.join(repoRoot, "packages/sidecar");
  mkdirSync(path.join(packageRoot, "src/supervision"), { recursive: true });
  mkdirSync(path.join(packageRoot, "scripts"));
  mkdirSync(path.join(packageRoot, "node_modules"));
  writeFileSync(path.join(packageRoot, "src/supervision/child-entries.ts"), fixed);
  for (const file of ["package.json", "tsconfig.json", "vitest.config.ts"]) writeFileSync(path.join(packageRoot, file), "{}");
  writeFileSync(path.join(packageRoot, "scripts/tsconfig.json"), "{}");
  writeFileSync(path.join(repoRoot, "tsconfig.base.json"), "{}");
  for (const [name, target] of [["vitest", "vitest.mjs"], ["typescript", "bin/tsc"]] as const) {
    const directory = path.join(repoRoot, "node_modules", name);
    mkdirSync(path.dirname(path.join(directory, target)), { recursive: true });
    writeFileSync(path.join(directory, "package.json"), JSON.stringify({ name, exports: { [`./${target}`]: `./${target}` } }));
    writeFileSync(path.join(directory, target), "");
  }
  return { repoRoot, packageRoot, evidenceRoot: path.join(scratch(), "evidence") };
}

function fakeProcess({ mode = "ok", copies = [] }: { mode?: string; copies?: string[] } = {}) {
  return (input: ProofCommand): ProofProcessResult => {
    if (input.command === "git") return { exitCode: 0, signal: null, stdout: input.args[0] === "rev-parse" ? "a".repeat(40) : mode === "dirty" ? " M packages/sidecar/src/file.ts" : "", stderr: "" };
    if (input.args.includes("run")) {
      copies.push(input.cwd);
      const source = readFileSync(path.join(input.cwd, "src/supervision/child-entries.ts"), "utf8");
      const red = source === broken;
      const result = report({ red });
      if (red && mode === "setup") for (const suite of result.testResults) suite.assertionResults[0]!.failureMessages = ["Cannot find module"];
      if (mode !== "missing-report") writeFileSync(input.args[input.args.indexOf("--outputFile") + 1]!, JSON.stringify(result));
      return { exitCode: red || mode === "green-failed" ? 1 : 0, signal: mode === "signal" ? "SIGTERM" : null,
        stdout: red ? "actual red log" : "actual green log", stderr: "raw diagnostic" };
    }
    return { exitCode: mode === "typecheck" ? 2 : 0, signal: null, stdout: "typecheck log", stderr: "" };
  };
}

test("cloud runner mutates a disposable copy, retains commands and logs, and never edits the checkout", () => {
  const input = fixture(); const copies: string[] = [];
  const evidence = runL1SourceProof(input, { run: fakeProcess({ copies }) });
  expect(readFileSync(path.join(input.packageRoot, "src/supervision/child-entries.ts"), "utf8")).toBe(fixed);
  expect(evidence.scope).toBe("sidecar-source-red-green");
  expect(evidence.revision).toBe("a".repeat(40));
  expect(evidence.commands.map(({ exitCode }) => exitCode)).toEqual([0, 0, 0, 1]);
  expect(evidence.source.fixedSha256).not.toBe(evidence.source.mutatedSha256);
  expect(readFileSync(path.join(input.evidenceRoot, "green.stdout.log"), "utf8")).toBe("actual green log");
  expect(readFileSync(path.join(input.evidenceRoot, "red.stderr.log"), "utf8")).toBe("raw diagnostic");
  expect(JSON.parse(readFileSync(path.join(input.evidenceRoot, "evidence.json"), "utf8"))).toEqual(evidence);
  expect(copies).toHaveLength(2);
  expect(copies[0]).not.toBe(input.packageRoot);
  for (const copy of copies) expect(() => readFileSync(path.join(copy, "src/supervision/child-entries.ts"))).toThrow();
});

test("cloud runner retains failed evidence without a success manifest and cleans disposable sources", () => {
  const input = fixture(); const copies: string[] = [];
  expect(() => runL1SourceProof(input, { run: fakeProcess({ mode: "setup", copies }) })).toThrow("historical listener failure");
  expect(readFileSync(path.join(input.packageRoot, "src/supervision/child-entries.ts"), "utf8")).toBe(fixed);
  expect(readFileSync(path.join(input.evidenceRoot, "red.stdout.log"), "utf8")).toBe("actual red log");
  expect(() => readFileSync(path.join(input.evidenceRoot, "evidence.json"))).toThrow();
  expect(JSON.parse(readFileSync(path.join(input.evidenceRoot, "commands.json"), "utf8"))).toHaveLength(4);
  for (const copy of copies) expect(() => readFileSync(path.join(copy, "src/supervision/child-entries.ts"))).toThrow();
});

test("cloud runner leaves tool caches in disposable node_modules directories", () => {
  const input = fixture(); const run = fakeProcess();
  runL1SourceProof(input, { run: command => {
    if (command.args.includes("run")) {
      const cache = path.join(command.cwd, "node_modules/.vite");
      mkdirSync(cache); writeFileSync(path.join(cache, "probe"), "temporary cache");
    }
    return run(command);
  } });
  expect(() => readFileSync(path.join(input.packageRoot, "node_modules/.vite/probe"))).toThrow();
  expect(() => readFileSync(path.join(input.repoRoot, "node_modules/.vite/probe"))).toThrow();
});

test("cloud runner refuses dirty input, failed typechecks and reused evidence directories", () => {
  const dirty = fixture();
  expect(() => runL1SourceProof(dirty, { run: fakeProcess({ mode: "dirty" }) })).toThrow("commit the sidecar inputs");
  const typecheck = fixture();
  expect(() => runL1SourceProof(typecheck, { run: fakeProcess({ mode: "typecheck" }) })).toThrow("typecheck");
  expect(() => readFileSync(path.join(typecheck.evidenceRoot, "evidence.json"))).toThrow();
  const existing = fixture(); mkdirSync(existing.evidenceRoot);
  writeFileSync(path.join(existing.evidenceRoot, "evidence.json"), "previous evidence");
  expect(() => runL1SourceProof(existing, { run: fakeProcess() })).toThrow("new evidence directory");
  expect(readFileSync(path.join(existing.evidenceRoot, "evidence.json"), "utf8")).toBe("previous evidence");
});

test("cloud runner refuses missing reports, failed green commands and interrupted commands", () => {
  for (const [mode, message] of [["missing-report", "Vitest JSON"], ["green-failed", "exit codes"], ["signal", "terminated by signal"]] as const) {
    const input = fixture();
    expect(() => runL1SourceProof(input, { run: fakeProcess({ mode }) })).toThrow(message);
    expect(() => readFileSync(path.join(input.evidenceRoot, "evidence.json"))).toThrow();
    expect(readFileSync(path.join(input.packageRoot, "src/supervision/child-entries.ts"), "utf8")).toBe(fixed);
  }
});

test("cloud runner refuses source symlinks instead of mutating their original targets", () => {
  const input = fixture();
  const outside = path.join(scratch(), "linked-source.ts"); writeFileSync(outside, fixed);
  const file = path.join(input.packageRoot, "src/supervision/child-entries.ts");
  rmSync(file); symlinkSync(outside, file);
  expect(() => runL1SourceProof(input, { run: fakeProcess() })).toThrow("source/config symlinks");
  expect(readFileSync(outside, "utf8")).toBe(fixed);
  expect(() => readFileSync(path.join(input.evidenceRoot, "evidence.json"))).toThrow();
});
