import { existsSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { applyAllowlist } from './allowlist.js';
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

function appRoot(cwd: string): string {
  let current = resolve(cwd);
  // A worktree also exposes a .git file, so no Git subprocess is needed.
  while (!existsSync(join(current, '.git'))) {
    const parent = resolve(current, '..');
    if (parent === current) return cwd;
    current = parent;
  }
  return current;
}

function fileFindings(root: string, cwd: string, input: ToolInput, matcher: CapabilityMatcher): Finding[] {
  const file = input.file_path ?? input.notebook_path;
  if (!file) return [];
  const absolute = resolve(cwd, file);
  const path = relative(root, absolute).split(sep).join('/');
  // Claude sometimes shares a hook across projects. Ignore writes beyond this app.
  if (isAbsolute(path) || path.startsWith('../') || isTestFile(path) || existsSync(absolute)) return [];
  const content = input.content ?? input.new_string ?? input.new_source ?? input.edits?.map(edit => edit.new_string ?? '').join('\n') ?? '';
  // A partial Edit payload is source text, so only parse a complete new manifest.
  if (/(?:^|\/)package\.json$/.test(path) && input.content) return manifestFindings(path, '{}', content, matcher);
  const sourcePath = path.replace(/\.ipynb$/, '.ts');
  const findings = sourceFinding(sourcePath, content, matcher);
  return findings.map(finding => ({ ...finding, path, message: path + finding.message.slice(sourcePath.length) }));
}

const ARG = /"(?:[^"\\]|\\.)*"|'[^']*'|&&|\|\||[;&|\n]|[^\s;&|'"]+/g;
const SEPARATOR = /^(?:&&|\|\||[;&|\n])$/;
const VALUE_FLAGS = new Set(['--filter', '-F', '--workspace', '--cwd', '-C', '--registry', '--tag']);
const MANAGERS = new Set(['npm', 'pnpm', 'yarn']);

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
  if (!MANAGERS.has(args[manager]!)) return [];
  const words = args.slice(manager + 1).filter((word, index, all) => !word.startsWith('-') && !VALUE_FLAGS.has(all[index - 1]!));
  // Avoid matching scripts or command arguments merely containing “add”.
  if (words[0] !== 'add') return [];
  return words.slice(1).map(dependencyName).filter(Boolean);
}

function addFindings(input: ToolInput, root: string, cwd: string, matcher: CapabilityMatcher): Finding[] {
  const path = relative(root, join(cwd, 'package.json')).split(sep).join('/');
  return argumentsFor(input.command ?? '').flatMap(packageArguments)
    .flatMap(name => dependencyFinding(path, name, matcher));
}

export function hook(payload: HookPayload, cwd: string, matcher: CapabilityMatcher): Finding[] {
  const input = payload.tool_input ?? {};
  const project = payload.cwd ?? cwd;
  const root = appRoot(project);
  const tool = payload.tool_name;
  if (tool === 'Bash') return applyAllowlist(join(root, 'jini-first.allow.json'), addFindings(input, root, project, matcher));
  if (!['Write', 'Edit', 'MultiWrite', 'MultiEdit', 'NotebookEdit'].includes(tool)) return [];
  const findings = (input.files ?? input.writes ?? [input]).flatMap(file => fileFindings(root, project, file, matcher));
  // Existing files and test writes stay unblocked even when an unrelated exception is stale.
  return findings.length ? applyAllowlist(join(root, 'jini-first.allow.json'), findings) : findings;
}
