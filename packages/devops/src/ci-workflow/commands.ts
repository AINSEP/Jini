import { readFileSync } from 'node:fs';
import { posix } from 'node:path';

export interface Manifest {
  directory: string;
  name?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  workspace?: boolean;
}

interface Command {
  text: string;
  args: string[];
  next?: string;
}

function commands(source: string): Command[] {
  const tokens = source.replace(/\\\r?\n/g, '').replace(/\${{.*?}}/gs, 'EXPRESSION')
    .match(/#[^\n]*|&&|\|\||[;\n]|(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s;&|'"\\])+/g) ?? [];
  const result: Command[] = [];
  let args: string[] = [];
  for (const token of [...tokens, '\n']) {
    if (token.startsWith('#')) continue;
    if (/^(?:&&|\|\||;|\n)$/.test(token)) {
      if (args.length) result.push({ text: args.join(' '), args, next: token });
      args = [];
    } else args.push(token);
  }
  return result;
}

function unquote(arg: string): string {
  return arg.replace(/^(['"])(.*)\1$/s, '$2');
}

const directoryFlag = /^(?:--dir|-C|--prefix)$/;
const filterFlag = /^(?:--filter|-F|--workspace|-w)$/;

function flagValues(args: string[], option: RegExp): string[] {
  return args.flatMap((arg, index) => {
    const [flag, inline] = arg.split('=', 2);
    const value = inline ?? args[index + 1];
    return flag && option.test(flag) && value !== undefined ? [unquote(value)] : [];
  });
}

function packagePositionals(flags: string[], filters: RegExp) {
  return flags.map((value, index) => ({ value: unquote(value), index }))
    .filter(({ value, index }) => {
      const previous = flags[index - 1] ?? '';
      return !value.startsWith('-') && value !== 'recursive' && !filters.test(previous) && !directoryFlag.test(previous);
    });
}

function pnpmOptions(manager: string, options: string[]) {
  return {
    root: options.includes('--workspace-root') || (manager === 'pnpm' && options.includes('-w')),
    includesRoot: options.includes('--include-workspace-root'),
    recursive: manager === 'pnpm' && options.some(arg => arg === '-r' || arg === '--recursive' || arg === 'recursive'),
    noBail: options.includes('--no-bail'),
  };
}

function packageCommand(args: string[]) {
  const executable = args.findIndex(arg => !/^\w+=/.test(arg) && arg !== 'env' && arg !== 'corepack');
  const [manager, ...flags] = args.slice(executable);
  if (!manager || !/^(pnpm|npm|yarn|bun)$/.test(manager)) return undefined;
  const filters = manager === 'pnpm' ? /^(?:--filter|-F)$/ : filterFlag;
  const positionals = packagePositionals(flags, filters);
  const verb = positionals[0]?.value;
  const explicit = /^run(?:-script)?$/.test(verb ?? '');
  const script = positionals[Number(explicit)];
  const options = flags.slice(0, script?.index);
  return {
    script: script?.value,
    run: explicit || !/^(?:add|audit|ci|exec|install|i|list|outdated|pack|publish|remove|update)$/.test(verb ?? ''),
    filters: flagValues(options, filters),
    directory: flagValues(options, directoryFlag).at(-1),
    ...pnpmOptions(manager, options),
  };
}

function globMatches(pattern: string, value: string): boolean {
  const escaped = pattern.split('*').map(part => part.replace(/[.*+?^\${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp(`^${escaped}$`).test(value);
}

function filterMatches(manifest: Manifest, filter: string, directory: string): boolean {
  const value = filter.replace(/^\.\.\.\^?|\^?\.\.\.$/g, '');
  if (value.startsWith('./')) return globMatches(posix.join(directory, value), manifest.directory);
  return [manifest.name ?? '', manifest.directory].some(candidate => globMatches(value, candidate));
}

const releaseTool = /^(?:git\s+(?:(?:-c|-C)\s+(?:"[^"]*"|'[^']*'|\S+)\s+)*(?:tag|push)|gh\s+release\s+(?:create|upload)|docker\s+push|kubectl\s+apply|(?:\S+\/)?changeset\s+publish)\b/;
const passiveCommand = /^(?:echo|printf|exit|set|shopt|cd|if|then|elif|else|fi|for|do|done|cp|mv|rm|mkdir|chmod|find|ln)\b|^\w+=/;
const releaseRunner = /^(?:(?:npx|pnpm exec|npm exec)\s+)?(?:changeset\s+publish|semantic-release\b)\b/;
const deployRunner = /^(?:(?:npx|pnpm exec|npm exec)\s+)?([\w-]+)\s+deploy\b/;

// Keep the workflow guard's command signatures in package data so parsing stays vendor-neutral.
const deploymentRunners: ReadonlySet<string> = new Set(JSON.parse(
  readFileSync(new URL('../../workflow-policy/deployment-runners.json', import.meta.url), 'utf8'),
) as string[]);
// A database made for a suite and a package manager setting prepare checks; they are not checks.
const setupTool = /^(?:(?:npm|pnpm|yarn)\s+config\s+set\b|createdb\b|psql\b.*\bCREATE DATABASE\b|git\s+(?:(?:-c|-C)\s+(?:"[^"]*"|'[^']*'|\S+)\s+)*(?:checkout|clone|config)\b|.*\bplaywright install\b|corepack enable\b|tsc\b(?!.*--noEmit)|vite build\b|node\b.*\s(?:\S*\/)?(?:build(?:-[\w-]+)?|pack-[\w-]+-tarballs)\.[cm]?[jt]s\b|tar\s+-[a-z]*c[a-z]*\b)/;

function isDeploymentCommand(text: string): boolean {
  const runner = deployRunner.exec(text)?.[1];
  return runner !== undefined && deploymentRunners.has(runner);
}

function release(command: Command): boolean {
  if (releaseTool.test(command.text) || releaseRunner.test(command.text) || isDeploymentCommand(command.text)) {
    return !command.args.includes('--dry-run');
  }
  if (/\bpublish-pending\.ts\b/.test(command.text)) return command.args.includes('--from-stage');
  if (command.args.includes('--dry-run')) return false;
  const script = packageCommand(command.args)?.script;
  return /^(?:publish|deploy|release|tag|push)(?:[:.-]|$)/.test(script ?? '');
}

function setup(command: Command): boolean {
  const script = packageCommand(command.args)?.script;
  return /^(?:install|ci|i|build|generate|pack)$/.test(script ?? '') || setupTool.test(command.text);
}

function isCheck(command: Command): boolean {
  if (setup(command) || release(command)) return false;
  return !passiveCommand.test(command.text) || Boolean(packageCommand(command.args));
}

function chainedCheck(command: Command, origin: string): boolean {
  if (!isCheck(command)) return false;
  // Build scripts can sequence artifact generation. Recognizable checks inside them still run independently.
  if (!/#build(?::[^ ]+)?$/.test(origin)) return true;
  return /\b(?:test|lint|typecheck|check|validate|eslint|vitest|jest|mocha|pytest|--noEmit)\b/i.test(command.text);
}

const checkScript = /^(?:test|lint|typecheck|type-check|check|validate|coverage|e2e|smoke|gates?)(?:[:.-]|$)/;
const checkTool = /\b(?:vitest|jest|mocha|pytest|eslint|oxlint|tsrs|semgrep|playwright test)\b|\bnode\b.*\s--test\b|\btsc\b.*--noEmit\b|\bnode\b.*\s(?:\S*\/)?(?:test|smoke|lint)[\w.-]*\.[cm]?[jt]s\b/;

/** Whether the source runs tests, lint or type checks, directly or through a package script. */
export function runsChecks(source: string, directory: string, manifests: Manifest[]): boolean {
  return walkCommands(source, directory, manifests).some(({ command }) =>
    checkScript.test(packageCommand(command.args)?.script ?? '') || checkTool.test(command.text));
}

export function isSetup(source: string): boolean {
  const list = commands(source);
  // Tool installers often bootstrap from an archive instead of a package manager.
  if (/>>\s*["']?\$(?:\{GITHUB_PATH\}|GITHUB_PATH)\b/.test(source) && list.some(({ text }) => /^curl\b/.test(text))) return true;
  return list.some(command => setup(command) || /^(?:mkdir|find|rm|cp|mv|ln)\b/.test(command.text)) && !list.some(isCheck);
}

interface Invocation {
  command: Command;
  previousCheck: Command | undefined;
  origin: string;
}

interface Script {
  source: string;
  directory: string;
  origin: string;
}

function scriptTargets(command: Command, directory: string, manifests: Manifest[]): Script[] {
  const invocation = packageCommand(command.args);
  if (!invocation?.run || !invocation.script) return [];
  const script = invocation.script;
  return manifestsFor(invocation, directory, manifests).flatMap(manifest => {
    const source = manifest.scripts?.[script];
    if (source === undefined) return [];
    return [{ source, directory: manifest.directory, origin: `${manifest.directory}/package.json#${script}` }];
  });
}

function wrappedChecks(command: Command): string[] {
  const runner = command.args.findIndex(arg => /(?:^|\/)run-checks\.mjs$/.test(arg));
  const wrapped = command.args[runner + 1];
  return runner > 0 && wrapped && command.args[0] === 'node' ? unquote(wrapped).split(' ::: ') : [];
}

// `if a && b; then` is one shell condition, and its failure never fails the step.
function shellConditions(list: Command[]): Set<Command> {
  const result = new Set<Command>();
  let open = false;
  for (const command of list) {
    open ||= /^(?:if|elif|while|until)$/.test(command.args[0] ?? '');
    if (open) result.add(command);
    if (command.next !== '&&' && command.next !== '||') open = false;
  }
  return result;
}

function walkCommands(source: string, directory: string, manifests: Manifest[]): Invocation[] {
  const visited = new Set<string>();
  const result: Invocation[] = [];
  function inspect(body: string, cwd: string, origin: string): void {
    let previousCheck: Command | undefined;
    const list = commands(body);
    const conditions = shellConditions(list);
    list.forEach(command => {
      const check = !conditions.has(command) && chainedCheck(command, origin);
      result.push({ command, previousCheck: check ? previousCheck : undefined, origin });
      if (check) previousCheck = command;
      if (command.next !== '&&') previousCheck = undefined;
      if (command.args[0] === 'cd' && command.args[1]) cwd = posix.join(cwd, unquote(command.args[1]));
      wrappedChecks(command).forEach(source => inspect(source, cwd, origin));
      scriptTargets(command, cwd, manifests).forEach(script => {
        if (visited.has(script.origin)) return;
        visited.add(script.origin);
        inspect(script.source, script.directory, script.origin);
      });
    });
  }
  inspect(source, posix.normalize(directory), '');
  return result;
}

export function isRelease(source: string, directory: string, manifests: Manifest[]): boolean {
  return walkCommands(source, directory, manifests).some(({ command }) => release(command));
}

export function commandFindings(source: string, directory: string, manifests: Manifest[]): string[] {
  return walkCommands(source, directory, manifests).flatMap(({ command, previousCheck, origin }) =>
    commandViolations(command, previousCheck).map(message => origin ? `${origin}: ${message}` : message));
}

function dependencyNames(manifest: Manifest): string[] {
  return Object.keys({ ...manifest.dependencies, ...manifest.devDependencies, ...manifest.optionalDependencies });
}

function relatedPackages(seeds: Manifest[], workspaces: Manifest[], direction: 'dependencies' | 'dependents') {
  const result = new Set(seeds);
  for (const entry of result) {
    const name = entry.name;
    if (!name) continue;
    const dependencies = dependencyNames(entry);
    const related = direction === 'dependencies'
      ? workspaces.filter(candidate => dependencies.includes(candidate.name ?? ''))
      : workspaces.filter(candidate => dependencyNames(candidate).includes(name));
    related.forEach(candidate => result.add(candidate));
  }
  return [...result];
}

function selectFilter(filter: string, directory: string, workspaces: Manifest[]): Manifest[] {
  const seeds = workspaces.filter(manifest => filterMatches(manifest, filter, directory));
  const dependencies = filter.endsWith('...');
  const dependents = filter.startsWith('...');
  const selected = [
    ...seeds,
    ...(dependencies ? relatedPackages(seeds, workspaces, 'dependencies') : []),
    ...(dependents ? relatedPackages(seeds, workspaces, 'dependents') : []),
  ];
  return /(?:^\.\.\.\^|\^\.\.\.$)/.test(filter) ? selected.filter(item => !seeds.includes(item)) : selected;
}

function filteredManifests(filters: string[], directory: string, manifests: Manifest[]): Manifest[] {
  const included = filters.filter(filter => !filter.startsWith('!'));
  const excluded = filters.filter(filter => filter.startsWith('!')).flatMap(filter => selectFilter(filter.slice(1), directory, manifests));
  const selected = included.length ? included.flatMap(filter => selectFilter(filter, directory, manifests)) : manifests;
  return [...new Set(selected)].filter(manifest => !excluded.includes(manifest));
}

function manifestsFor(invocation: NonNullable<ReturnType<typeof packageCommand>>, cwd: string, manifests: Manifest[]) {
  const directory = invocation.root ? '.' : posix.join(cwd, invocation.directory ?? '.');
  const workspaces = manifests.filter(manifest => manifest.workspace !== false);
  if (invocation.filters.length) return filteredManifests(invocation.filters, directory, workspaces);
  if (invocation.recursive && invocation.includesRoot) return workspaces;
  if (invocation.recursive) return workspaces.filter(manifest => manifest.directory !== '.');
  return manifests.filter(manifest => manifest.directory === directory);
}

function commandViolations(command: Command, previousCheck: Command | undefined): string[] {
  if (release(command)) return [];
  const findings: string[] = [];
  const invocation = packageCommand(command.args);
  if (command.args.some(arg => /^--bail(?:=|$)/.test(unquote(arg)))) findings.push(`remove --bail from ${command.text}`);
  if (invocation?.recursive && invocation.run && invocation.script && !invocation.noBail) {
    findings.push(`recursive pnpm run requires --no-bail: ${command.text}`);
  }
  if (previousCheck) {
    findings.push(`run checks independently of && (after ${previousCheck.text}): ${command.text}`);
  }
  return findings;
}
