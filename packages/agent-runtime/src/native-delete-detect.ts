/**
 * Does this shell text delete something: files, folders, cloud objects, containers, cluster
 * resources, database data, or uncommitted work in a git tree?
 *
 * Only deletes are asked about, so everything this module does not positively recognise as a delete
 * runs with no card. It reads the text only. WHAT IT CANNOT SEE: a script file or program that
 * deletes files when run (`node clean.js`, `python x.py`, `npm run build`, `make clean`, a binary),
 * a script piped in from a file or a download, a shell alias or function defined outside the text,
 * and a command name assembled at run time from parts that never spell a delete command. Service
 * clients (see `native-delete-services.ts`) are read by their own words only: SQL or a script loaded
 * from a file, a variable used as an argument, a delete made through a web API or an SDK, and a
 * command run inside a container, pod or remote database shell are not seen either.
 *
 * The text is parsed with `unbash`, a zero-dependency bash parser: quotes, escapes, heredocs,
 * substitutions and compound commands together are too much grammar to re-implement here safely.
 * PowerShell and cmd text goes through the same parser; where it cannot follow, the unreadable-text
 * rule below applies.
 */
import { forEachChild, parse, type Command, type Pipeline, type Redirection, type SyntaxNode } from 'unbash';
import { SERVICE_RULES } from './native-delete-services.js';

export type FoundDelete = 'delete' | 'unreadable';

const MAX_DEPTH = 8;

/** `rm` and `rmdir` are also PowerShell aliases of Remove-Item, as are the cmd-style names. */
const DELETE_PROGRAMS: ReadonlySet<string> = new Set(['rm', 'rmdir', 'unlink', 'srm', 'rimraf', 'trash', 'trash-put',
  'remove-item', 'ri', 'del', 'erase', 'rd']);

/** Consulted only for text that could not be parsed, or a command name built at run time. */
const DELETE_WORD = new RegExp([
  String.raw`(?<![\w.$-])(?:rm|rmdir|unlink|srm|rimraf|rmtree|remove-item|ri|del|erase|rd)(?![\w.-])`,
  String.raw`\bgit\s+clean\b`,
  String.raw`\s--?delete\b`,
  String.raw`\bshred\b[^\n]*\s(?:-\w*u|--remove)`,
  String.raw`::Delete\(`,
  String.raw`\.Delete\(\)`,
].join('|'), 'i');

const POWERSHELL_CMDLET = /\b(?:Get|Set|New|Remove|Test|Write|Out|ForEach|Where)-[A-Z]\w*/;

interface Scan {
  readonly depth: number;
  readonly variables: Map<string, string>;
  unreadable: boolean;
}

/** A program reached through the text: its words, and any literal text fed to its standard input. */
interface Call {
  readonly args: readonly string[];
  readonly stdin: readonly string[];
  readonly scan: Scan;
}

export function findDelete(command: string): FoundDelete | undefined {
  const scan: Scan = { depth: 0, variables: new Map(), unreadable: false };
  if (scriptDeletes(command, scan)) return 'delete';
  // PowerShell escapes with a backtick, which this parser would read as opening a substitution.
  if (command.includes('`') && POWERSHELL_CMDLET.test(command) && scriptDeletes(command.replaceAll('`', ''), scan)) return 'delete';
  if (scan.unreadable && DELETE_WORD.test(command)) return 'unreadable';
  return undefined;
}

function scriptDeletes(text: string, outer: Scan): boolean {
  if (outer.depth >= MAX_DEPTH) return DELETE_WORD.test(text);
  const scan: Scan = { depth: outer.depth + 1, variables: outer.variables, unreadable: false };
  let found = false;
  try {
    visit(parse(text), scan, () => { found = true; });
  } catch (error) {
    // Very deep nesting can overflow the parser or the walk. Judge such text by its words
    // instead of failing the approval request.
    if (!(error instanceof Error)) throw error;
    scan.unreadable = true;
  }
  if (scan.unreadable) outer.unreadable = true;
  // Nested text (`sh -c '...'`) that cannot be read is judged by its own words.
  return found || (scan.unreadable && outer.depth > 0 && DELETE_WORD.test(text));
}

function visit(node: SyntaxNode, scan: Scan, found: () => void) {
  if ('errors' in node && node.errors?.length) scan.unreadable = true;
  if (node.type === 'Assignment' && node.value.type === 'Word') scan.variables.set(node.name, node.value.value);
  if (node.type === 'Command' && commandDeletes(node, [], scan)) found();
  if (node.type === 'Pipeline' && pipedTextDeletes(node, scan)) found();
  forEachChild(node, child => visit(child, scan, found));
}

function wordsOf(command: Command) {
  if (!command.name) return [];
  return [command.name.value, ...command.args.map(arg => arg.type === 'Word' ? arg.value : arg.text)];
}

/** Heredoc and here-string text attached to one command. */
function inputText(redirects: readonly Redirection[]) {
  return redirects.flatMap(redirect => {
    if (redirect.type === 'HereDoc') return [redirect.body.text];
    if (redirect.type === 'HereString') return [redirect.target?.value ?? ''];
    return [];
  });
}

function commandDeletes(command: Command, piped: readonly string[], scan: Scan) {
  return runs(wordsOf(command), [...inputText(command.redirects), ...piped], scan);
}

/** `cat <<EOF | sh` and `echo 'rm x' | bash`: earlier text in a pipe is what a later shell runs. */
function pipedTextDeletes(pipeline: Pipeline, scan: Scan) {
  const written: string[] = [];
  return pipeline.commands.some(node => {
    if (node.type !== 'Command') return false;
    const deletes = written.length > 0 && commandDeletes(node, written, scan);
    const [name, ...args] = wordsOf(node);
    if (name === 'echo' || name === 'printf') written.push(printed(name, args));
    written.push(...inputText(node.redirects));
    return deletes;
  });
}

/** The text `echo` or `printf` writes, without its flags or a bare `%s` format. */
function printed(name: string, args: readonly string[]) {
  const first = args.findIndex(arg => !/^-[neE]+$/.test(arg));
  const rest = args.slice(Math.max(first, 0));
  const text = name === 'printf' && /^(?:%s|\\n|\s)+$/.test(rest[0] ?? '') ? rest.slice(1).join('\n') : rest.join(' ');
  return text.replaceAll('\\n', '\n');
}

function programName(word: string) {
  return word.slice(Math.max(word.lastIndexOf('/'), word.lastIndexOf('\\')) + 1)
    // `npx tool@3` runs `tool`.
    .toLowerCase().replace(/(?<=.)@[\w.^~*-]+$/, '').replace(/\.(?:exe|cmd|bat|com)$/, '');
}

function runs(words: readonly string[], stdin: readonly string[], scan: Scan): boolean {
  const [head, ...args] = words;
  if (head === undefined) return false;
  if (/[$`{]/.test(head)) return dynamicDeletes(head, args, stdin, scan);
  const name = programName(head);
  if (DELETE_PROGRAMS.has(name)) return true;
  const call = { args, stdin, scan };
  if (Object.hasOwn(RULES, name)) return RULES[name]!(call);
  if (Object.hasOwn(WRAPPERS, name)) return wrapped(WRAPPERS[name]!, call);
  if (SHELLS.has(name)) return shellDeletes(call);
  const language = languageOf(name);
  return language ? inlineCodeDeletes(language, call) : false;
}

/** `$RM x`, `$(which rm) x`: follow a variable set in the same text, else read the words. */
function dynamicDeletes(head: string, args: readonly string[], stdin: readonly string[], scan: Scan) {
  const variable = /^\$\{?(\w+)\}?$/.exec(head)?.[1];
  const value = variable === undefined ? undefined : scan.variables.get(variable);
  if (value === undefined) return DELETE_WORD.test(head);
  if (/[$`{]/.test(value)) return DELETE_WORD.test(value);
  return runs([...value.trim().split(/\s+/), ...args], stdin, scan);
}

interface Wrapper {
  /** Short option letters and long options that take the next word as their value. */
  readonly letters?: string;
  readonly long?: readonly string[];
  /** Operands before the wrapped command, such as the duration of `timeout`. */
  readonly operands?: number;
}

const WRAPPERS: Readonly<Record<string, Wrapper>> = {
  sudo: { letters: 'ughpCTrtUDR', long: ['--user', '--group', '--host', '--prompt', '--chdir'] },
  doas: { letters: 'uaC' },
  builtin: {}, nohup: {}, setsid: {}, busybox: {}, chronic: {}, unbuffer: {}, caffeinate: {}, bunx: {},
  exec: { letters: 'a' },
  time: { letters: 'fo', long: ['--format', '--output'] },
  nice: { letters: 'n', long: ['--adjustment'] },
  ionice: { letters: 'cnp' },
  stdbuf: { letters: 'ioe' },
  timeout: { letters: 'sk', long: ['--signal', '--kill-after'], operands: 1 },
  xargs: { letters: 'InPLdEsa', long: ['--max-args', '--max-procs', '--delimiter', '--arg-file', '--max-lines'] },
  parallel: { letters: 'j', long: ['--jobs'] },
  npx: { letters: 'p', long: ['--package'] },
};

function takesNextWord(option: string, { letters = '', long = [] }: Wrapper) {
  if (option.startsWith('--')) return long.includes(option);
  if (!/^-[A-Za-z0-9]+$/.test(option)) return false;
  // In a cluster such as `-Eu`, only a value letter in last position takes the next word.
  return option.slice(1).split('').findIndex(letter => letters.includes(letter)) === option.length - 2;
}

/** How many words an option or assignment occupies; 0 for an operand. */
function optionWidth(arg: string, wrapper: Wrapper) {
  if (/^\w+=/.test(arg)) return 1;
  if (!arg.startsWith('-') || arg.length === 1) return 0;
  return takesNextWord(arg, wrapper) ? 2 : 1;
}

/** The index of the first word that is neither an option, its value, nor an assignment. */
function firstOperand(args: readonly string[], wrapper: Wrapper) {
  let index = 0;
  while (index < args.length) {
    if (args[index] === '--') return index + 1;
    const width = optionWidth(args[index]!, wrapper);
    if (width === 0) break;
    index += width;
  }
  return index;
}

function wrapped(wrapper: Wrapper, { args, stdin, scan }: Call) {
  return runs(args.slice(firstOperand(args, wrapper) + (wrapper.operands ?? 0)), stdin, scan);
}

function joined(args: readonly string[], scan: Scan) {
  return args.length > 0 && scriptDeletes(args.join(' '), scan);
}

/** `pnpm exec`, `npm exec`, `yarn dlx`: a package manager running a named program. */
function packageRunner({ args, stdin, scan }: Call) {
  const index = firstOperand(args, { letters: 'CF', long: ['--filter', '--dir', '--prefix', '--workspace'] });
  if (args[index] === 'rimraf') return true;
  if (!['exec', 'dlx'].includes(args[index] ?? '')) return false;
  const rest = args.slice(index + 1);
  return runs(rest.slice(firstOperand(rest, WRAPPERS.npx!)), stdin, scan);
}

function gitDeletes({ args }: Call) {
  const index = firstOperand(args, { letters: 'Cc', long: ['--git-dir', '--work-tree', '--namespace'] });
  const [subcommand, ...rest] = args.slice(index);
  if (subcommand === 'worktree') return rest[0] === 'remove';
  if (subcommand === 'rm') return !flags(rest).some(flag => flag === '--cached' || isDryRun(flag));
  if (subcommand === 'reset') return flags(rest).includes('--hard');
  if (subcommand === 'restore') return restoreChangesFiles(rest);
  return subcommand === 'clean' && !flags(rest, 'e').some(isDryRun);
}

/** `git restore` writes the working tree unless it was pointed at the index alone. */
function restoreChangesFiles(args: readonly string[]) {
  const options = flags(args, 's');
  // The value of `-s` may be attached, so its letters are not read as further flags.
  const has = (long: string, letter: string) => options.some(option => option === long
    || new RegExp(`^-(?!s)[A-Za-z]*${letter}`).test(option));
  if (options.includes('--help')) return false;
  return has('--worktree', 'W') || !has('--staged', 'S');
}

function isDryRun(flag: string) {
  // A cluster such as `-fn`. Two checks, because one pattern for both backtracks on long words.
  return flag === '--dry-run' || (/^-[A-Za-z]+$/.test(flag) && flag.includes('n'));
}

/** Option words before `--`, leaving out the value of the short option `valueLetter`. */
function flags(args: readonly string[], valueLetter?: string) {
  const found: string[] = [];
  for (let index = 0; index < args.length && args[index] !== '--'; index++) {
    const arg = args[index]!;
    if (valueLetter && arg === `-${valueLetter}`) {
      index++; // The next word is this option's value, not a flag.
      continue;
    }
    if (arg.startsWith('-')) found.push(arg);
  }
  return found;
}

function rsyncDeletes({ args }: Call) {
  // The value of `-e` or `-f` can start with a dash and is not a flag of rsync itself.
  const options = args.filter((arg, index) => arg.startsWith('-') && !['-e', '-f'].includes(args[index - 1] ?? ''));
  return options.some(arg => /^--del(?:$|ete)/.test(arg)) && !options.some(isDryRun);
}

function findDeletes({ args, scan }: Call) {
  if (args.includes('-delete')) return true;
  return args.some((arg, index) => {
    if (!['-exec', '-execdir', '-ok', '-okdir'].includes(arg)) return false;
    const rest = args.slice(index + 1);
    const end = rest.findIndex(word => word === ';' || word === '+');
    return runs(end < 0 ? rest : rest.slice(0, end), [], scan);
  });
}

function sshDeletes({ args, stdin, scan }: Call) {
  const rest = args.slice(firstOperand(args, { letters: 'bcDEeFIiJLlmOopQRSWw' }) + 1);
  return rest.length ? joined(rest, scan) : stdin.some(text => scriptDeletes(text, scan));
}

function optionValue(args: readonly string[], option: RegExp) {
  const index = args.findIndex(arg => option.test(arg));
  return index < 0 ? undefined : args[index + 1];
}

function commandString({ args, scan }: Call, option: RegExp) {
  const value = optionValue(args, option);
  return value !== undefined && scriptDeletes(value, scan);
}

function envDeletes(call: Call) {
  return commandString(call, /^(?:-S|--split-string)$/)
    || wrapped({ letters: 'uCS', long: ['--unset', '--chdir', '--split-string'] }, call);
}

function commandBuiltinDeletes(call: Call) {
  // `command -v rm` only looks the name up.
  return !call.args.some(arg => /^-[pvV]*[vV]/.test(arg)) && wrapped({}, call);
}

function flockDeletes(call: Call) {
  return commandString(call, /^(?:-c|--command)$/) || wrapped({ letters: 'wE', operands: 1 }, call);
}

const BASE64 = /^([A-Za-z0-9+/]*)(={0,2})$/;

/** Groups of four, where a last group of two or three may be padded to four or left short. */
function isBase64(value: string) {
  const match = BASE64.exec(value);
  if (!match) return false;
  const remainder = match[1]!.length % 4;
  const padding = match[2]!.length;
  // Without padding only a single leftover character is impossible; with it, the group must reach four.
  return padding === 0 ? remainder !== 1 : remainder + padding === 4;
}

/** PowerShell refuses an encoded command that is not base64, so such a value runs nothing. */
function decodedPowerShell(value: string) {
  if (!isBase64(value)) return '';
  const bytes = Uint8Array.from(atob(value), char => char.charCodeAt(0));
  return new TextDecoder('utf-16le').decode(bytes);
}

function powerShellDeletes({ args, stdin, scan }: Call) {
  const encoded = optionValue(args, /^-(?:e|ec|enc|encodedcommand)$/i);
  if (encoded !== undefined) return scriptDeletes(decodedPowerShell(encoded), scan);
  const command = args.findIndex(arg => /^-(?:c|command)$/i.test(arg));
  if (command >= 0) return joined(args.slice(command + 1), scan);
  if (args.some(arg => /^-(?:f|file)$/i.test(arg))) return false;
  const rest = args.filter((arg, index) => !arg.startsWith('-')
    && !/^-(?:ep|executionpolicy|wd|workingdirectory|windowstyle)$/i.test(args[index - 1] ?? ''));
  return rest.length ? joined(rest, scan) : stdin.some(text => scriptDeletes(text, scan));
}

function cmdDeletes({ args, scan }: Call) {
  const command = args.findIndex(arg => /^\/\/?[ck]$/i.test(arg));
  return command >= 0 && joined(args.slice(command + 1), scan);
}

/** PowerShell script blocks: `ForEach-Object { Remove-Item $_ }`. */
function scriptBlockDeletes({ args, scan }: Call) {
  return joined(args.filter(arg => arg !== '{' && arg !== '}'), scan);
}

const RULES: Readonly<Record<string, (call: Call) => boolean>> = {
  ...SERVICE_RULES,
  git: gitDeletes,
  find: findDeletes,
  rsync: rsyncDeletes,
  shred: ({ args }) => flags(args).some(flag => /^--remove(?:=|$)|^-[A-Za-z]*u/.test(flag)),
  gio: ({ args }) => args[0] === 'remove' || args[0] === 'trash',
  env: envDeletes,
  command: commandBuiltinDeletes,
  flock: flockDeletes,
  pnpm: packageRunner,
  npm: packageRunner,
  yarn: packageRunner,
  eval: ({ args, scan }) => joined(args, scan),
  watch: ({ args, scan }) => joined(args.slice(firstOperand(args, { letters: 'n', long: ['--interval'] })), scan),
  trap: ({ args, scan }) => joined(args.filter(arg => !arg.startsWith('-')).slice(0, 1), scan),
  su: call => commandString(call, /^(?:-c|--command)$/),
  ssh: sshDeletes,
  cmd: cmdDeletes,
  powershell: powerShellDeletes,
  pwsh: powerShellDeletes,
  'foreach-object': scriptBlockDeletes,
  'where-object': scriptBlockDeletes,
  'invoke-command': scriptBlockDeletes,
  icm: scriptBlockDeletes,
  'start-job': scriptBlockDeletes,
  '%': scriptBlockDeletes,
};

const SHELLS: ReadonlySet<string> = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash', 'fish']);

/** `sh -c text` runs the text; a shell with no script operand runs its standard input. */
function shellDeletes({ args, stdin, scan }: Call) {
  let inline = false;
  let fromStdin = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (/^[-+][oO]$/.test(arg)) {
      index++; // `-o` takes the next word as its option name.
      continue;
    }
    if (/^-[A-Za-z]+$/.test(arg)) {
      inline ||= arg.includes('c');
      fromStdin ||= arg.includes('s');
    }
    // With -s the operands are arguments. Otherwise a first operand without -c is a script file.
    if (!arg.startsWith('-') && !fromStdin) return inline && scriptDeletes(arg, scan);
  }
  return stdin.some(text => scriptDeletes(text, scan));
}

interface Language {
  /** The option whose value is inline source. */
  readonly inline: RegExp;
  readonly deletes: RegExp;
}

const PYTHON: Language = { inline: /^-[A-Za-z]*c$/, deletes: new RegExp([
  String.raw`\bos\.(?:remove|unlink|rmdir|removedirs)\b`, String.raw`\brmtree\b`, String.raw`\.(?:unlink|rmdir)\s*\(`,
  String.raw`\bsend2trash\b`, String.raw`\bfrom\s+os\s+import\b[^\n;]*\b(?:remove|unlink|rmdir|removedirs)\b`,
].join('|')) };
const JAVASCRIPT: Language = { inline: /^(?:-[ep]+|--eval|--print|eval)$/, deletes: new RegExp([
  String.raw`\b(?:unlink|unlinkSync|rm|rmSync|rmdir|rmdirSync|rimraf|rimrafSync)\b\s*\(`,
  String.raw`\b(?:fs|fse|fsp|promises)\.(?:remove|removeSync|emptyDir|emptyDirSync)\b`, String.raw`\bDeno\.remove`,
].join('|')) };
const PERL: Language = { inline: /^-[A-Za-z]*[eE]$/, deletes: /\b(?:unlink|rmdir|rmtree|remove_tree)\b/ };
const RUBY: Language = { inline: /^-[A-Za-z]*e$/, deletes: new RegExp([
  String.raw`\b(?:File|Dir)\.(?:delete|unlink|rmdir)\b`, String.raw`\bFileUtils\.(?:rm|remove)\w*`,
  String.raw`\brm_r?f\b`, String.raw`\.(?:rmtree|unlink)\b`,
].join('|')) };
const PHP: Language = { inline: /^-r$/, deletes: /\b(?:unlink|rmdir)\s*\(/ };

function languageOf(name: string) {
  if (/^(?:python(?:\d(?:\.\d+)?)?|py)$/.test(name)) return PYTHON;
  if (['node', 'nodejs', 'deno', 'bun'].includes(name)) return JAVASCRIPT;
  if (name === 'perl') return PERL;
  if (name === 'ruby') return RUBY;
  return name === 'php' ? PHP : undefined;
}

/** Inline code that starts a process is also read for a delete command in its string literals. */
const STARTS_PROCESS = /\bos\.(?:system|popen)\b|\bsubprocess\b|child_process|\b(?:exec|execSync|execFileSync|spawn|spawnSync|system)\s*\(|`/;
const STRING_LITERAL = /(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;

function codeDeletes(language: Language, code: string, scan: Scan) {
  if (language.deletes.test(code)) return true;
  if (!STARTS_PROCESS.test(code)) return false;
  return [...code.matchAll(STRING_LITERAL)].some(match => scriptDeletes(match[2]!, scan));
}

function inlineCodeDeletes(language: Language, { args, stdin, scan }: Call) {
  const inline = optionValue(args, language.inline);
  if (inline !== undefined) return codeDeletes(language, inline, scan);
  // A script file operand cannot be seen; otherwise the source arrives on standard input.
  if (!args.includes('-') && args.some(arg => !arg.startsWith('-'))) return false;
  return stdin.some(text => codeDeletes(language, text, scan));
}
