import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

export interface ProofCommand { command: string; args: string[]; cwd: string }
export interface ProofProcessResult { exitCode: number | null; signal: string | null; stdout: string; stderr: string }
type Runner = (input: ProofCommand) => ProofProcessResult;
type RecordedCommand = ProofCommand & { exitCode: number | null; signal: string | null; log: string };
type Assertion = { file: string; name: string; status: string; failures: string[] };
interface Session { run: Runner; evidenceRoot: string; commands: RecordedCommand[] }

const registration = "entry.server.onExit({ listener: (exit) => this.handleExit({ key, entry, exit }) });";
const mutation = "entry.server.onExit((exit: ChildExit) => this.handleExit({ key, entry, exit }));";
const sourceFile = "src/supervision/child-entries.ts";
const targets = [
  "src/supervision/__tests__/child-entries.test.ts",
  "src/supervision/__tests__/child-exit-signal.test.ts", "scripts/l1-proof.test.ts",
];
const regressions = [
  ["child-entries.test.ts", "a crashed child stops being reported as live — the plain Map keeps it forever"],
  ["child-entries.test.ts", "an exit that already happened before the entry was stored is still seen"],
  ["child-exit-signal.test.ts", "the repaired entry store observes synchronous replay through the real subscription shape"],
  ["l1-proof.test.ts", "L1 proof checks crashes, synchronous replay, deliberate stops, replacement and restart"],
] as const;

/** Fail closed when source drift makes the historical one-line control ambiguous. */
export function mutateL1Registration({ source }: { source: string }) {
  assert.equal(source.split(registration).length, 2, "L1 source: expected exactly one repaired subscription; inspect source drift");
  return source.replace(registration, mutation);
}

function record({ value }: { value: unknown }): Record<string, unknown> {
  assert.ok(typeof value === "object" && value !== null && !Array.isArray(value), "L1 source: malformed Vitest JSON object");
  return value as Record<string, unknown>;
}

function assertions({ report }: { report: unknown }): Assertion[] {
  const root = record({ value: report });
  assert.ok(Array.isArray(root.testResults), "L1 source: malformed Vitest JSON testResults");
  return root.testResults.flatMap((value: unknown) => {
    const suite = record({ value });
    assert.ok(typeof suite.name === "string" && Array.isArray(suite.assertionResults), "L1 source: malformed Vitest JSON suite");
    assert.ok(suite.message === "" && suite.assertionResults.length > 0,
      "L1 source: suite error or empty suite cannot prove a listener regression");
    const file = path.basename(suite.name.replaceAll("\\", "/"));
    return suite.assertionResults.map((value: unknown) => {
      const test = record({ value });
      assert.ok(typeof test.fullName === "string" && typeof test.status === "string", "L1 source: malformed Vitest JSON assertion");
      assert.ok(Array.isArray(test.failureMessages) && test.failureMessages.every((line: unknown) => typeof line === "string"),
        "L1 source: malformed Vitest JSON failureMessages");
      return { file, name: test.fullName, status: test.status, failures: test.failureMessages as string[] };
    });
  });
}

function historicalFailure({ file, name, failures }: Assertion) {
  // This fixture invokes its captured listener by array index, so Node names callbacks[0].
  const indexed = file === "child-entries.test.ts" && name === "repeated notifications report the original entry only once";
  const pattern = indexed ? /TypeError: callbacks\[0\] is not a function/ : /listener is not a function/;
  return failures.length > 0 && failures.every(message => pattern.test(message));
}

/** A failed import or missing suite is not evidence that the repaired behavior regressed. */
export function validateL1Pair({ green, red, greenExit, redExit }: {
  green: unknown; red: unknown; greenExit: number | null; redExit: number | null;
}) {
  assert.ok(greenExit === 0 && redExit === 1, "L1 source: expected green/red exit codes 0/1");
  const good = assertions({ report: green }); const bad = assertions({ report: red });
  const identity = ({ file, name }: Assertion) => `${file}:${name}`;
  assert.deepEqual(good.map(identity).sort(), bad.map(identity).sort(), "L1 source: red and green must execute the same tests");
  assert.ok(good.length > 0 && good.every(test => test.status === "passed"), "L1 source: all green tests must pass without skips");
  assert.ok(record({ value: green }).success === true && record({ value: red }).success === false,
    "L1 source: Vitest success flags disagree with paired results");
  for (const [file, name] of regressions) {
    const test = bad.find(test => test.file === file && test.name === name);
    assert.ok(test?.status === "failed" && test.failures.some(message => /TypeError: listener is not a function/.test(message)),
      `L1 source: missing historical listener failure in ${name}`);
  }
  assert.ok(bad.every(test => test.status === "passed" || (test.status === "failed" && historicalFailure(test))),
  "L1 source: red contains skipped tests or failures unrelated to the historical listener mismatch");
  return { tests: good.length, regressions: regressions.map(([, name]) => name) };
}

function runProcess({ command, args, cwd }: ProofCommand): ProofProcessResult {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", timeout: 600_000, maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, CI: "true", NO_COLOR: "1", FORCE_COLOR: "0" } });
  return { exitCode: result.status, signal: result.signal, stdout: result.stdout ?? "",
    stderr: (result.stderr ?? "") + (result.error ? `\nL1 source: command could not complete (${result.error.name})` : "") };
}

function gitRead({ run, repoRoot, args }: { run: Runner; repoRoot: string; args: string[] }) {
  const result = run({ command: "git", args, cwd: repoRoot });
  assert.ok(result.exitCode === 0 && result.signal === null, "L1 source: cannot read checkout revision/status; use a Git checkout");
  return result.stdout.trim();
}

function capture({ session, command, args, cwd, log }: { session: Session; log: string } & ProofCommand) {
  const result = session.run({ command, args, cwd });
  writeFileSync(path.join(session.evidenceRoot, `${log}.stdout.log`), result.stdout);
  writeFileSync(path.join(session.evidenceRoot, `${log}.stderr.log`), result.stderr);
  session.commands.push({ command, args, cwd, log, exitCode: result.exitCode, signal: result.signal });
  // Persist after every command, so a failed or interrupted job retains useful evidence.
  writeFileSync(path.join(session.evidenceRoot, "commands.json"), JSON.stringify(session.commands, null, 2));
  assert.equal(result.signal, null, "L1 source: command terminated by signal; inspect the retained logs");
  return result.exitCode;
}

function linkDependencies({ original, destination }: { original: string; destination: string }) {
  mkdirSync(destination);
  // Keep .vite/cache directories local instead of writing through a node_modules directory link.
  for (const entry of readdirSync(original, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || (!entry.isDirectory() && !entry.isSymbolicLink())) continue;
    symlinkSync(realpathSync(path.join(original, entry.name)), path.join(destination, entry.name),
      process.platform === "win32" ? "junction" : "dir");
  }
}

function copyInput({ source, destination }: { source: string; destination: string }) {
  cpSync(source, destination, { recursive: true, filter: file => {
    // A copied symlink would let the red write escape its disposable tree.
    assert.ok(!lstatSync(file).isSymbolicLink(), "L1 source: source/config symlinks cannot supply isolated revision evidence");
    return true;
  } });
}

function copyPackage({ repoRoot, workspace, variant }: { repoRoot: string; workspace: string; variant: string }) {
  const root = path.join(workspace, variant); const destination = path.join(root, "packages/sidecar");
  const original = path.join(repoRoot, "packages/sidecar");
  mkdirSync(destination, { recursive: true });
  for (const name of ["src", "scripts", "package.json", "tsconfig.json", "vitest.config.ts"]) {
    copyInput({ source: path.join(original, name), destination: path.join(destination, name) });
  }
  copyInput({ source: path.join(repoRoot, "tsconfig.base.json"), destination: path.join(root, "tsconfig.base.json") });
  linkDependencies({ original: path.join(repoRoot, "node_modules"), destination: path.join(root, "node_modules") });
  linkDependencies({ original: path.join(original, "node_modules"), destination: path.join(destination, "node_modules") });
  return destination;
}

function runChecks({ session, greenRoot, redRoot, repoRoot }: {
  session: Session; greenRoot: string; redRoot: string; repoRoot: string;
}) {
  const require = createRequire(path.join(repoRoot, "package.json"));
  const vitest = require.resolve("vitest/vitest.mjs"); const tsc = require.resolve("typescript/bin/tsc");
  for (const [config, log] of [["tsconfig.json", "typecheck-source"], ["scripts/tsconfig.json", "typecheck-scripts"]] as const) {
    const exit = capture({ session, command: process.execPath, args: [tsc, "-p", config, "--noEmit"], cwd: greenRoot, log });
    assert.equal(exit, 0, `L1 source: ${log} failed; inspect the retained typecheck logs`);
  }
  const codes = [greenRoot, redRoot].map((cwd, index) => {
    const log = index === 0 ? "green" : "red";
    return capture({ session, command: process.execPath, cwd, log, args: [vitest, "run", ...targets,
      "--reporter=default", "--reporter=json", "--outputFile", path.join(session.evidenceRoot, `${log}.vitest.json`)] });
  });
  const readReport = ({ log }: { log: string }): unknown => {
    try { return JSON.parse(readFileSync(path.join(session.evidenceRoot, `${log}.vitest.json`), "utf8")); }
    catch { throw new Error(`L1 source: missing or invalid ${log} Vitest JSON; inspect retained logs for setup errors`); }
  };
  return validateL1Pair({ green: readReport({ log: "green" }), red: readReport({ log: "red" }), greenExit: codes[0]!, redExit: codes[1]! });
}

function collectSourceEvidence({ repoRoot, evidenceRoot, revision, run }: {
  repoRoot: string; evidenceRoot: string; revision: string; run: Runner;
}) {
  const workspace = mkdtempSync(path.join(tmpdir(), "sidecar-l1-source-"));
  const session: Session = { run, evidenceRoot, commands: [] };
  try {
    const greenRoot = copyPackage({ repoRoot, workspace, variant: "green" });
    // Copy the captured green tree, so red differs by exactly the one registration line.
    cpSync(path.join(workspace, "green"), path.join(workspace, "red"), { recursive: true });
    const redRoot = path.join(workspace, "red/packages/sidecar");
    const fixed = readFileSync(path.join(greenRoot, sourceFile), "utf8");
    const mutated = mutateL1Registration({ source: fixed });
    writeFileSync(path.join(redRoot, sourceFile), mutated);
    const digest = ({ text }: { text: string }) => createHash("sha256").update(text).digest("hex");
    const source = { file: sourceFile, fixedSha256: digest({ text: fixed }), mutatedSha256: digest({ text: mutated }) };
    writeFileSync(path.join(evidenceRoot, "mutation.json"), JSON.stringify({ revision, source, registration, mutation }, null, 2));
    const checks = runChecks({ session, greenRoot, redRoot, repoRoot });
    return { schemaVersion: 1, scope: "sidecar-source-red-green", revision, source, checks,
      runtime: { node: process.version, platform: process.platform, arch: process.arch }, commands: session.commands };
  } finally { rmSync(workspace, { recursive: true, force: true }); }
}

/** Cloud-only execution: never mutate the checkout or reuse an old evidence directory. */
export function runL1SourceProof({ repoRoot, evidenceRoot }: { repoRoot: string; evidenceRoot: string }, {
  run = runProcess,
}: { run?: Runner } = {}) {
  repoRoot = realpathSync(repoRoot); evidenceRoot = path.resolve(evidenceRoot);
  const revision = gitRead({ run, repoRoot, args: ["rev-parse", "HEAD"] });
  assert.match(revision, /^[a-f0-9]{40,64}$/, "L1 source: Git did not return a full source revision");
  assert.equal(gitRead({ run, repoRoot, args: ["status", "--porcelain", "--untracked-files=all", "--", "packages/sidecar", "tsconfig.base.json"] }), "",
    "L1 source: commit the sidecar inputs and base tsconfig before collecting revision evidence");
  try { mkdirSync(evidenceRoot); }
  catch { throw new Error("L1 source: choose a new evidence directory with an existing writable parent"); }
  const evidence = collectSourceEvidence({ repoRoot, evidenceRoot, revision, run });
  writeFileSync(path.join(evidenceRoot, "evidence.json"), JSON.stringify(evidence, null, 2));
  return evidence;
}
