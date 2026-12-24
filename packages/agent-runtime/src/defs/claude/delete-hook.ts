import type { Frame } from '@jini-ai/core/contracts/agents/live-chat-session';
import { classifyDeleteShell, type NativeOperation } from '../../native-delete-policy.js';
import type { NativeDeleteTurn } from '../../native-delete-turn.js';

function operation(name: unknown, input: Frame, cwd: string): NativeOperation | undefined {
  if (name === 'Bash' || name === 'PowerShell') {
    const command = typeof input.command === 'string' ? input.command : '';
    if (classifyDeleteShell(command).mode === 'pass') return;
    return { kind: 'shell', command, cwd };
  }
  if (typeof name !== 'string' || !/^(?:delete|remove)(?:_?(?:file|directory|path)s?)?$/i.test(name)) return;
  return { kind: 'native', tool: name, paths: pathsOf(input) };
}

function pathsOf(input: Frame) {
  const paths = input.paths ?? [input.file_path ?? input.path];
  return Array.isArray(paths) && paths.every(p => typeof p === 'string') ? paths : [];
}

export function deleteRequest(request: Frame, turn: NativeDeleteTurn) {
  const hook = request.input as Frame | undefined;
  if (!hook) return;
  const cwd = typeof hook.cwd === 'string' ? hook.cwd : turn.cwd;
  const op = operation(hook.tool_name, (hook.tool_input as Frame) ?? {}, cwd ?? '');
  if (op) return { id: String(request.tool_use_id ?? hook.tool_use_id ?? ''), operation: op };
}

/** Only siblings announced together can share a decision. A hook without a message asks on its own. */
export function observeDeletes(frame: Frame, turn: NativeDeleteTurn) {
  const message = frame.message as Frame | undefined;
  if (!Array.isArray(message?.content)) return;
  const entries = message.content.flatMap((block: Frame) => {
    if (block?.type !== 'tool_use' || typeof block.id !== 'string') return [];
    const op = operation(block.name, (block.input as Frame) ?? {}, turn.cwd ?? '');
    return op ? [{ id: block.id, operation: op, ...(op.kind === 'shell' ? { provisionalShellCwd: true as const } : {}) }] : [];
  });
  turn.observe(entries, message.id);
}
