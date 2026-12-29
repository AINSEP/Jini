import type { ResolvedDeleteTarget } from './delete-approval.js';
import type { DeleteOutcome } from './delete-message.js';
import { findDelete } from './native-delete-detect.js';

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

type ShellPlan = { mode: 'pass' } | { mode: 'raw-command'; reason: string } |
  { mode: 'targets'; paths: string[]; splitPrefix?: string; followsLinks?: boolean };
const raw = { mode: 'raw-command', reason: 'This command deletes files. The exact files cannot be worked out before it runs.' } as const;
const unreadable = { mode: 'raw-command', reason: 'This command names a delete command, and its text could not be read fully.' } as const;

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

/** Targets are listed only for one plain delete command; any other shell syntax shows the text. */
function plainDelete(command: string): ShellPlan {
  if (!/^[a-zA-Z0-9_./ -]+$/.test(command)) return raw;
  const words = command.trim().split(/ +/);
  if (['rm', 'rmdir', 'unlink'].includes(words[0]!)) return removal(words);
  // shred writes through a link, so the card may only list it when the operand is a regular file.
  if (words.length === 3 && words[0] === 'shred' && words[1] === '-u' && !words[2]!.startsWith('-')) {
    return { mode: 'targets', paths: [words[2]!], followsLinks: true };
  }
  return raw;
}

/**
 * Only a delete is asked about: every other command passes, including ones that overwrite, move or
 * run scripts. A script or program that deletes files when it runs is not visible here; see
 * `native-delete-detect.ts` for what is read.
 */
export function classifyDeleteShell(command: string): ShellPlan {
  const found = findDelete(command);
  if (!found) return { mode: 'pass' };
  return found === 'unreadable' ? unreadable : plainDelete(command);
}
