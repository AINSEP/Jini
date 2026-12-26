import { describeErrorForLog } from '@jini-ai/core/model-facing-tool-errors';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { parse } from 'yaml';
import type { Manifest } from './commands.js';
import { inspectWorkflow, type WorkflowFinding } from './workflow.js';

function nonSourceDirectory(path: string): boolean {
  return /(?:^|[\\/])(?:node_modules|\.git|dist|build|coverage|vendor)(?:[\\/]|$)/.test(path);
}

function workspaceMembers(root: string, patterns: string[]): Set<string> {
  const included = patterns.filter(pattern => !pattern.startsWith('!'));
  const excluded = patterns.filter(pattern => pattern.startsWith('!')).map(pattern => posix.join(pattern.slice(1), 'package.json'));
  const paths = globSync(included.map(pattern => posix.join(pattern, 'package.json')), { cwd: root, exclude: excluded });
  return new Set(paths);
}

function scriptsIn(root: string): Manifest[] {
  const workspaceFile = join(root, 'pnpm-workspace.yaml');
  const workspace = existsSync(workspaceFile)
    ? (parse(readFileSync(workspaceFile, 'utf8')) as { packages?: string[] } | null)?.packages
    : undefined;
  const rootFile = 'package.json';
  const rootManifest = existsSync(join(root, rootFile))
    ? JSON.parse(readFileSync(join(root, rootFile), 'utf8')) as Manifest & { workspaces?: string[] | { packages?: string[] } }
    : undefined;
  const npm = rootManifest?.workspaces;
  const patterns = workspace ?? (Array.isArray(npm) ? npm : npm?.packages) ?? [];
  // Workspace selection and direct working-directory calls have different package scopes.
  const members = workspaceMembers(root, patterns);
  return globSync('**/package.json', { cwd: root, exclude: nonSourceDirectory }).toSorted().map(file => ({
    ...JSON.parse(readFileSync(join(root, file), 'utf8')) as Manifest,
    directory: dirname(file).replaceAll('\\', '/'),
    workspace: file === rootFile || members.has(file),
  }));
}

export function scanCiWorkflows(root: string): WorkflowFinding[] {
  const files = globSync('.github/workflows/*.{yml,yaml}', { cwd: root }).toSorted();
  if (!files.length) return [];
  const manifests = scriptsIn(root);
  return files.flatMap(file => inspectWorkflow(file, readFileSync(join(root, file), 'utf8'), manifests));
}

export function formatWorkflowFinding(finding: WorkflowFinding): string {
  return `${finding.file} [job ${finding.job}, step ${finding.step}] ${finding.reason}`;
}

export function runCiWorkflowCli(root: string): number {
  try {
    const findings = scanCiWorkflows(root);
    for (const finding of findings) process.stderr.write(`[${finding.rule}] ${formatWorkflowFinding(finding)}\n`);
    if (!findings.length) process.stdout.write('CI workflow guard: ok\n');
    return Number(findings.length > 0);
  } catch (error) {
    process.stderr.write(`CI workflow guard: ${describeErrorForLog({ err: error })}\n`);
    return 2;
  }
}
