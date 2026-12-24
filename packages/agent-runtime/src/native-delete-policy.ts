import type { ResolvedDeleteTarget } from './delete-approval.js';
import type { DeleteOutcome } from './delete-message.js';

export type NativeOperation =
  | { readonly kind: 'shell'; readonly command: string; readonly cwd: string }
  | { readonly kind: 'native'; readonly tool: string; readonly paths: readonly string[] };
export type NativeExecution = (operation: NativeOperation, targets: readonly ResolvedDeleteTarget[]) => Promise<void>;
export type NativeDeleteHook = (operation: NativeOperation, execute: NativeExecution) => Promise<readonly DeleteOutcome[]>;

/** Install at the launch boundary. The executor must enforce no-follow for the supplied entries. */
export async function executeNativeWithPolicy(
  { operation, execute }: { operation: NativeOperation; execute: NativeExecution },
  { deleteApproval }: { deleteApproval?: NativeDeleteHook } = {},
) {
  if (deleteApproval) return deleteApproval(structuredClone(operation), execute);
  await execute(operation, []);
  return [];
}

type ShellPlan = { mode: 'pass' } | { mode: 'raw-command' } |
  { mode: 'targets'; paths: string[]; splitPrefix?: string; overwrite?: boolean };
const raw = { mode: 'raw-command' } as const;

function removal(words: string[]): ShellPlan {
  const [name, ...paths] = words;
  const prefix = [name];
  // Only flags that leave the operand set intact can be split across calls.
  if (name === 'rm' && /^-[rfR]+$/.test(paths[0] ?? '')) prefix.push(paths.shift());
  if (paths[0] === '--') prefix.push(paths.shift());
  // Without an explicit terminator, option-looking operands can change the operation.
  if (!prefix.includes('--') && paths.some(path => path.startsWith('-'))) return raw;
  if (!paths.length || (name === 'unlink' && paths.length !== 1)) return raw;
  return { mode: 'targets', paths, splitPrefix: prefix.join(' ') };
}

function overwriteOperands(words: string[]) {
  const [name, ...args] = words;
  // git pathspecs, recursive find walks, and implicit destinations require raw consent.
  if (name === 'truncate' && args[0] === '-s' && /^\d+$/.test(args[1] ?? '')) args.splice(0, 2);
  if (name === 'shred' && args[0] === '-u') args.shift();
  return args;
}

function overwrite(words: string[]): ShellPlan {
  const name = words[0]!;
  const args = overwriteOperands(words);
  if (args.some(arg => arg.startsWith('-'))) return raw;
  if (name === 'mv' && args.length === 2) return { mode: 'targets', paths: args, overwrite: true };
  if (name === 'cp' && args.length === 2) return { mode: 'targets', paths: args.slice(1), overwrite: true };
  if (['truncate', 'shred'].includes(name!) && args.length === 1) return { mode: 'targets', paths: args, overwrite: true };
  return raw;
}

/** Intentionally tiny POSIX grammar. Any unconsumed syntax requires verbatim consent. */
export function classifyDeleteShell(command: string): ShellPlan {
  // Redirection is recognized only with a literal, side-effect-free producer.
  const redirect = /^(?:echo(?: +[a-zA-Z0-9_./-]+)*|:) *> *([a-zA-Z0-9_./-]+)$/.exec(command);
  if (redirect) return { mode: 'targets', paths: [redirect[1]!], overwrite: true };
  if (!/^[a-zA-Z0-9_./ -]+$/.test(command)) return raw;
  const words = command.trim().split(/ +/);
  const name = words[0]!;
  if (isOrdinaryCommand(command, words, name)) return { mode: 'pass' };
  if (['rm', 'rmdir', 'unlink'].includes(name)) return removal(words);
  return overwrite(words);
}

function isOrdinaryCommand(command: string, words: string[], name: string) {
  // Match complete, understood commands. Extra shell syntax still needs verbatim review.
  if (/^(?:git +status|npm +test)$/.test(command.trim())) return true;
  // Only display options for listing: some apparently read-only programs can invoke helpers.
  if (name === 'ls' && words.slice(1).every(word => !word.startsWith('-') || /^-[alAhFtrS]+$/.test(word))) return true;
  if (['pwd', 'whoami'].includes(name) && words.length === 1) return true;
  if (name === 'cat' && words.slice(1).every(word => !word.startsWith('-'))) return true;
  return false;
}
