import { existsSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { dependencyFinding, dependencyName, isTestFile, manifestFindings, sourceFinding, type Finding } from './findings.js';
import type { CapabilityMatcher } from './index.js';

interface ToolInput {
  file_path?: string;
  notebook_path?: string;
  content?: string;
  new_string?: string;
  new_source?: string;
  edits?: ToolInput[];
  files?: ToolInput[];
  writes?: ToolInput[];
  command?: string;
}

interface HookPayload {
  cwd?: string;
  tool_name: string;
  tool_input?: ToolInput;
}

function hasGitRoot(directory: string): boolean {
  const marker = join(directory, '.git');
  // A worktree also exposes a .git file, so no Git subprocess is needed.
  if (statSync(marker, { throwIfNoEntry: false })?.isFile()) return true;
  // An empty directory named .git does not establish a repository root.
  return existsSync(join(marker, 'HEAD'));
}

function appRoot(cwd: string): string {
  let current = resolve(cwd);
  while (!hasGitRoot(current)) {
    const parent = resolve(current, '..');
    if (parent === current) return cwd;
    current = parent;
  }
  return current;
}

function newFilePath(root: string, cwd: string, file: string | undefined): string | undefined {
  if (!file) return undefined;
  const absolute = resolve(cwd, file);
  const path = relative(root, absolute).split(sep).join('/');
  // Claude sometimes shares a hook across projects. Ignore writes beyond this app.
  if (isAbsolute(path) || path.startsWith('../') || isTestFile(path) || existsSync(absolute)) return undefined;
  return path;
}

function toolContent(input: ToolInput): string {
  return input.content ?? input.new_string ?? input.new_source ?? input.edits?.map(edit => edit.new_string ?? '').join('\n') ?? '';
}

function fileFindings(root: string, cwd: string, input: ToolInput, matcher: CapabilityMatcher): Finding[] {
  const path = newFilePath(root, cwd, input.file_path ?? input.notebook_path);
  if (!path) return [];
  // A partial Edit payload is source text, so only parse a complete new manifest.
  if (/(?:^|\/)package\.json$/.test(path) && input.content) return manifestFindings(path, '{}', input.content, matcher);
  const sourcePath = path.replace(/\.ipynb$/, '.ts');
  return sourceFinding(sourcePath, toolContent(input), matcher)
    .map(finding => ({ ...finding, path, message: path + finding.message.slice(sourcePath.length) }));
}

const ARG = /"(?:[^"\\]|\\.)*"|'[^']*'|&&|\|\||[;&|\n]|[^\s;&|'"]+/g;
const SEPARATOR = /^(?:&&|\|\||[;&|\n])$/;
const VALUE_FLAGS: readonly string[] = ['--filter', '-F', '--workspace', '--cwd', '-C', '--registry', '--tag'];
const MANAGERS: readonly string[] = ['npm', 'pnpm', 'yarn'];

function argumentsFor(command: string): string[][] {
  const groups: string[][] = [[]];
  for (const token of command.match(ARG) ?? []) {
    if (SEPARATOR.test(token)) groups.push([]);
    else groups.at(-1)!.push(token.replace(/^(['"])(.*)\1$/, '$2'));
  }
  return groups;
}

function packageArguments(args: string[]): string[] {
  const manager = args.findIndex(arg => !/^(?:env|command|\w+=.*)$/.test(arg));
  if (!MANAGERS.includes(args[manager]!)) return [];
  const words = args.slice(manager + 1).filter((word, index, all) => !word.startsWith('-') && !VALUE_FLAGS.includes(all[index - 1]!));
  // Avoid matching scripts or command arguments merely containing “add”.
  if (words[0] !== 'add') return [];
  return words.slice(1).map(dependencyName).filter(Boolean);
}

function addFindings(input: ToolInput, root: string, cwd: string, matcher: CapabilityMatcher): Finding[] {
  const path = relative(root, join(cwd, 'package.json')).split(sep).join('/');
  return argumentsFor(input.command ?? '').flatMap(packageArguments)
    .flatMap(name => dependencyFinding(path, name, matcher));
}

function toolFindings(payload: HookPayload, root: string, cwd: string, matcher: CapabilityMatcher): Finding[] {
  const input = payload.tool_input ?? {};
  const tool = payload.tool_name;
  if (tool === 'Bash') return addFindings(input, root, cwd, matcher);
  if (!['Write', 'Edit', 'MultiWrite', 'MultiEdit', 'NotebookEdit'].includes(tool)) return [];
  return (input.files ?? input.writes ?? [input]).flatMap(file => fileFindings(root, cwd, file, matcher));
}

export function hook(payload: HookPayload, cwd: string, matcher: CapabilityMatcher): Finding[] {
  const project = payload.cwd ?? cwd;
  const root = appRoot(project);
  // Local hooks have no trusted PR label history or base policy.
  return toolFindings(payload, root, project, matcher);
}
