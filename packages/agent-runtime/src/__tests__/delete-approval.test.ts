import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bindDeleteTurn, createMcpDeleteHook, prepareDeleteMessage, type DeleteBinding } from '../delete-message.js';
import type { DeleteApprovalProposal, DeleteApprovalPort } from '../delete-approval.js';
import { NativeDeleteTurn } from '../native-delete-turn.js';
import { createNativeDeleteHook } from '../native-delete-hook.js';
import { executeNativeWithPolicy } from '../native-tool-policy.js';
import { providerTurnAdapters, runProviderToolTurn } from '../providers/tool-turn.js';
import { executeOpenAiToolCalls } from '../providers/openai-chat-tool-results.js';

let root: string;
const path = (name: string) => join(root, name);
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'delete-test-'));
  for (const name of ['a', 'b', 'c']) writeFileSync(path(name), 'secret');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function binding(requestApproval: DeleteApprovalPort['requestApproval']): DeleteBinding {
  return {
    workspaceRoot: root, turnId: 'turn', signal: new AbortController().signal,
    port: { requestApproval },
    paths: call => (call.input as { paths: string[] }).paths,
    singleInput: (_, target) => ({ path: target }),
  };
}
const remove = async (args: Record<string, unknown>) => unlinkSync(String(args.path));
const call = (...paths: string[]) => ({ name: 'remove', input: { paths } });

it.each([true, false])('one decision per assistant message, including duplicate call IDs, approved=%s', async approved => {
  const cards: DeleteApprovalProposal[] = [];
  const deleteApproval = binding(async proposal => {
    cards.push(proposal);
    expect(existsSync(path('a'))).toBe(true);
    return { approved };
  });
  const results: unknown[] = [];
  await runProviderToolTurn({
    protocol: 'openai', apiKey: 'key', system: '', model: 'model', messages: [], tools: [{ id: 'remove' }],
    onEvent: () => {}, executeTool: async request => {
      await remove(request.input as Record<string, unknown>);
      return { content: 'done' };
    },
    adapters: { ...providerTurnAdapters, openai: async (required, options) => {
      const calls = ['a', 'b'].map(name => ({ id: 'same', ...call(name) }));
      const output = await executeOpenAiToolCalls({ executeTool: options!.executeTool!, calls, onEvent: required.onEvent });
      results.push(...output.toolResultMessages);
      return { finishReason: 'stop', toolTurns: 1 };
    } },
  }, { deleteApproval });
  expect(cards).toHaveLength(1);
  expect(cards[0]).toMatchObject({ mode: 'targets', targets: ['a', 'b'].map(name => ({
    realPath: path(name), kind: 'file', exists: true, sizeOrEntryCount: 6, source: { kind: 'mcp', tool: 'remove' },
  })) });
  expect(JSON.stringify(cards)).not.toContain('secret');
  expect(JSON.stringify(results)).toContain(approved ? 'deleted' : 'DENIED');
  expect(['a', 'b'].map(name => existsSync(path(name)))).toEqual([!approved, !approved]);
});

it('withdraws an unanswered card on adapter end and ignores late consent', async () => {
  let answer!: (decision: { approved: boolean }) => void;
  let withdrawn!: AbortSignal;
  let ended!: () => void;
  const deleteApproval = binding(async (_, ctx) => {
    withdrawn = ctx.signal;
    ended();
    return new Promise(resolve => { answer = resolve; });
  });
  let result: unknown;
  await runProviderToolTurn({
    protocol: 'openai', apiKey: 'key', system: '', model: 'model', messages: [], tools: [{ id: 'remove' }],
    onEvent: () => {}, executeTool: async () => { unlinkSync(path('a')); return { content: '' }; },
    adapters: { ...providerTurnAdapters, openai: async (required, options) => {
      ended = () => required.onEvent({ type: 'end', reason: 'stop' });
      result = await options!.executeTool!({ id: 'one', ...call('a') });
      return { finishReason: 'stop', toolTurns: 1 };
    } },
  }, { deleteApproval });
  expect(withdrawn.aborted).toBe(true);
  answer({ approved: true });
  expect(JSON.stringify(result)).toContain('CANCELLED');
  expect(existsSync(path('a'))).toBe(true);
});

it('refuses the whole set before prompting for a parent symlink escape', async () => {
  symlinkSync(tmpdir(), path('out'));
  let prompts = 0;
  const actions = await prepareDeleteMessage([call('a'), call('out/victim')], binding(async () => {
    prompts++;
    return { approved: true };
  }));
  for (const action of actions) expect(await action!(remove)).toMatchObject([{ code: 'INVALID_PATH', path: 'out/victim' }]);
  expect(prompts).toBe(0);
  expect(existsSync(path('a'))).toBe(true);
});

it('preserves serial boundaries and reports partial failure without following the link', async () => {
  symlinkSync('a', path('link'));
  const cards: DeleteApprovalProposal[] = [];
  const hook = createMcpDeleteHook(binding(async proposal => {
    cards.push(proposal);
    if (cards.length === 1) {
      renameSync(path('b'), path('old'));
      writeFileSync(path('b'), 'replacement');
    }
    return { approved: true };
  }));
  expect(await hook(call('b', 'missing', 'link'), remove)).toMatchObject([
    { status: 'fingerprint-changed', code: 'CHANGED', path: 'b' }, { status: 'missing' }, { status: 'deleted' },
  ]);
  expect(cards[0]).toMatchObject({ targets: [{}, {}, { kind: 'symlink', linkTarget: 'a', realPath: path('link') }] });
  expect(readFileSync(path('b'), 'utf8')).toBe('replacement');
  expect(await hook(call('c'), remove)).toEqual([{ path: 'c', status: 'deleted' }]);
  expect(cards).toHaveLength(2);
  expect(existsSync(path('a'))).toBe(true);
});

it('blocks a real shell before launch and executes only after acceptance', async () => {
  const operation = { kind: 'shell', command: 'rm a', cwd: root } as const;
  for (const approved of [false, true]) {
    const deleteApproval = createNativeDeleteHook(binding(async proposal => {
      expect(proposal).toMatchObject({ mode: 'targets', targets: [{ realPath: path('a') }] });
      expect(existsSync(path('a'))).toBe(true);
      return { approved };
    }));
    const result = await executeNativeWithPolicy({ operation, execute: async op => {
      if (op.kind === 'shell') execFileSync('/bin/sh', ['-c', op.command], { cwd: op.cwd });
    } }, { deleteApproval });
    expect(result[0]?.status).toBe(approved ? 'deleted' : 'error');
    expect(existsSync(path('a'))).toBe(!approved);
  }
});

it('keeps the original working directory bound to a live shell approval', async () => {
  mkdirSync(path('first'));
  mkdirSync(path('second'));
  writeFileSync(path('first/a'), 'draft');
  symlinkSync('first', path('current'));
  const execute = vi.fn(async () => {});
  const hook = createNativeDeleteHook(binding(async proposal => {
    expect(proposal).toMatchObject({ targets: [{ realPath: path('first/a') }] });
    unlinkSync(path('current'));
    symlinkSync('second', path('current'));
    return { approved: true };
  }), { wholeCall: true });
  expect(await hook({ kind: 'shell', command: 'rm a', cwd: path('current') }, execute)).toMatchObject([{ code: 'CHANGED' }]);
  expect(execute).not.toHaveBeenCalled();
});

it.each(['rm *', 'rm $file', 'rm $(pwd)', 'python -c pass', 'node -e x', 'perl -e x', 'sh -c x', 'bash -c x',
  'eval x', 'ls | xargs rm', 'find . -exec rm {} +', 'sed -i s/a/b/ a', 'dd of=a', 'rsync --delete a b',
  'tee a', 'echo x >| a', 'cd sub && rm a', 'git clean -fd', 'git reset --hard', 'git restore a',
  'git checkout -- a', 'find . -delete'])('requires verbatim approval of %s', async command => {
  const cards: DeleteApprovalProposal[] = [];
  const hook = createNativeDeleteHook(binding(async proposal => { cards.push(proposal); return { approved: false }; }));
  const result = await hook({ kind: 'shell', command, cwd: root }, async () => { unlinkSync(path('a')); });
  expect(cards).toMatchObject([{ mode: 'raw-command', command, cwd: root }]);
  expect(result[0]?.code).toBe('DENIED');
  expect(existsSync(path('a'))).toBe(true);
});

it.each([true, false])('limits explicit serial grants to this turn and workspace, valid=%s', async valid => {
  let prompts = 0;
  mkdirSync(path('d'));
  for (const name of ['a', 'b', 'c']) writeFileSync(path(`d/${name}`), 'secret');
  const deleteApproval = binding(async () => {
    prompts++;
    return { approved: true, allowDirectoryForTurn: valid ? realpathSync(path('d')) : tmpdir() };
  });
  const validated: string[] = [];
  deleteApproval.port.validatePath = async target => { validated.push(target); return { ok: true }; };
  async function run(names: string[]) {
    await runProviderToolTurn({
      protocol: 'openai', apiKey: 'key', system: '', model: 'model', messages: [], tools: [{ id: 'remove' }],
      onEvent: () => {}, executeTool: async request => {
        await remove(request.input as Record<string, unknown>);
        return { content: 'ok' };
      },
      adapters: { ...providerTurnAdapters, openai: async (_, options) => {
        for (const id of names) {
          await options!.executeTool!({ id, ...call(id) });
          expect(existsSync(path(id))).toBe(false);
        }
        return { finishReason: 'stop', toolTurns: names.length };
      } },
    }, { deleteApproval });
  }
  await run(['d/a', 'd/b']);
  expect(prompts).toBe(valid ? 1 : 2);
  await run(['d/c']);
  expect(prompts).toBe(valid ? 2 : 3);
  expect(validated).toEqual(['d/a', 'd/b', 'd/c'].map(path));
});

it.each(['rmdir a', 'unlink a', 'truncate -s 0 a', 'shred -u a', 'mv b a', 'cp b a', 'echo x > a'])(
  'proposes concrete destructive operands before %s', async command => {
    const cards: DeleteApprovalProposal[] = [];
    const hook = createNativeDeleteHook(binding(async proposal => { cards.push(proposal); return { approved: false }; }));
    await hook({ kind: 'shell', command, cwd: root }, async () => { unlinkSync(path('a')); });
    expect(cards).toMatchObject([{ mode: 'targets', targets: expect.arrayContaining([
      expect.objectContaining({ realPath: path('a'), source: { kind: 'shell', command } }),
    ]) }]);
    expect(existsSync(path('a'))).toBe(true);
  },
);

it('keeps going after a native executor error and refuses a swapped symlink', async () => {
  const hook = createNativeDeleteHook(binding(async () => {
    unlinkSync(path('a'));
    symlinkSync('b', path('a'));
    return { approved: true };
  }));
  const outcomes = await hook({ kind: 'native', tool: 'delete', paths: ['a', 'b', 'c'] }, async op => {
    if (op.kind !== 'native' || op.paths[0] === path('b')) throw new Error('executor failure');
    unlinkSync(op.paths[0]!);
  });
  expect(outcomes.map(o => o.status)).toEqual(['fingerprint-changed', 'error', 'deleted']);
  expect(readFileSync(path('a'), 'utf8')).toBe('secret');
  expect(existsSync(path('c'))).toBe(false);
});

it('keeps an independent read available after a delete denial', async () => {
  const b = binding(async () => ({ approved: false }));
  const [read, deletion] = await prepareDeleteMessage([{ name: 'read', input: {} }, call('a')], {
    ...b, paths: c => c.name === 'read' ? null : b.paths(c),
  });
  expect(read).toBeNull();
  expect(await deletion!(remove)).toMatchObject([{ code: 'DENIED' }]);
  expect(existsSync(path('a'))).toBe(true);
});

it('refuses every target on host validation failure without opening a card', async () => {
  let cards = 0;
  const b = binding(async () => { cards++; return { approved: true }; });
  b.port.validatePath = async target => target === path('b')
    ? { ok: false, path: target, code: 'PROTECTED', reason: 'protected file' } : { ok: true };
  const [action] = await prepareDeleteMessage([call('a', 'b')], b);
  expect(await action!(remove)).toMatchObject([{ code: 'INVALID_PATH', path: 'b' }]);
  expect(cards).toBe(0);
  expect(existsSync(path('a'))).toBe(true);
});

it('does not reuse approved actions, including after unsuccessful execution', async () => {
  const [action] = await prepareDeleteMessage([call('a', 'b')], binding(async () => ({ approved: true })));
  expect(await action!(async () => { throw new Error('failure'); })).toEqual([
    { status: 'error', path: 'a', code: 'ERROR' }, { status: 'error', path: 'b', code: 'ERROR' },
  ]);
  expect(await action!(remove)).toMatchObject([{ code: 'DENIED' }]);
  expect(existsSync(path('a'))).toBe(true);
});

const wholeCall = (requestApproval: DeleteApprovalPort['requestApproval']): DeleteBinding =>
  ({ ...binding(requestApproval), wholeCall: true });

it('whole-call mode asks once and runs the original call once with its own input', async () => {
  const cards: DeleteApprovalProposal[] = [];
  const [action] = await prepareDeleteMessage([call('a', 'b')], wholeCall(async proposal => {
    cards.push(proposal);
    return { approved: true };
  }));
  const runs: unknown[] = [];
  const execute = async (input: Record<string, unknown>, context?: { approved: true }) => { runs.push([input, context]); };
  expect(await action!(execute)).toMatchObject([{ status: 'deleted' }, { status: 'deleted' }]);
  expect(await action!(execute)).toMatchObject([{ code: 'DENIED' }]);
  expect(runs).toEqual([[{ paths: ['a', 'b'] }, { approved: true }]]);
  expect(cards).toMatchObject([{ calls: [{ name: 'remove', input: { paths: ['a', 'b'] }, paths: ['a', 'b'] }] }]);
});

it.each(['denied', 'changed'] as const)('whole-call mode runs nothing when %s', async reason => {
  const [action] = await prepareDeleteMessage([call('a', 'b')],
    wholeCall(async () => ({ approved: reason === 'changed' })));
  if (reason === 'changed') { unlinkSync(path('b')); writeFileSync(path('b'), 'replaced'); }
  let runs = 0;
  const outcomes = await action!(async () => { runs += 1; });
  expect(runs).toBe(0);
  expect(outcomes.every(outcome => outcome.status !== 'deleted')).toBe(true);
  expect(JSON.stringify(outcomes)).toContain(reason === 'denied' ? 'DENIED' : 'CHANGED');
});

it('whole-call mode keeps the host result and marks the call approved, including under a directory grant', async () => {
  mkdirSync(path('d'));
  for (const name of ['d/x', 'd/y']) writeFileSync(path(name), 'secret');
  let cards = 0;
  const deleteApproval = wholeCall(async () => {
    cards += 1;
    return { approved: true, allowDirectoryForTurn: realpathSync(path('d')) };
  });
  const seen: unknown[] = [];
  const results: unknown[] = [];
  await runProviderToolTurn({
    protocol: 'openai', apiKey: 'key', system: '', model: 'model', messages: [], tools: [{ id: 'remove' }],
    onEvent: () => {}, executeTool: async request => {
      seen.push(request.deleteApproved);
      return { content: 'host says no', isError: true };
    },
    adapters: { ...providerTurnAdapters, openai: async (required, options) => {
      for (const name of ['d/x', 'd/y']) {
        const output = await executeOpenAiToolCalls({ executeTool: options!.executeTool!, calls: [{ id: name, ...call(name) }], onEvent: required.onEvent });
        results.push(...output.toolResultMessages);
      }
      return { finishReason: 'stop', toolTurns: 1 };
    } },
  }, { deleteApproval });
  expect(cards).toBe(1);
  expect(seen).toEqual([true, true]);
  expect(JSON.stringify(results)).toContain('host says no');
  expect(JSON.stringify(results)).not.toContain('Delete failed');
});

it.each([
  { approved: false, expired: true },
  { approved: false, reason: 'expired' },
  { approved: true, expired: true },
])('reports an unanswered card as EXPIRED and deletes nothing: %j', async decision => {
  const b = binding(async () => decision);
  const [read, deletion] = await prepareDeleteMessage([{ name: 'read', input: {} }, call('a')], {
    ...b, paths: c => c.name === 'read' ? null : b.paths(c),
  });
  expect(read).toBeNull();
  expect(await deletion!(remove)).toMatchObject([{ status: 'error', code: 'EXPIRED',
    reason: expect.stringContaining('The approval card expired before anyone answered. Ask again.') }]);
  const native = createNativeDeleteHook(b);
  expect(await native({ kind: 'native', tool: 'delete', paths: ['a'] }, async () => { unlinkSync(path('a')); }))
    .toMatchObject([{ code: 'EXPIRED' }]);
  expect(existsSync(path('a'))).toBe(true);
});

it.each(['exact', 'trailing slash', 'dot', 'symlink', 'letter case'])(
  'never grants the whole workspace root for the turn: %s', async spelling => {
    const real = realpathSync(root);
    symlinkSync(real, path('self'));
    const upper = real.toUpperCase();
    const grants: Record<string, string> = {
      exact: real, 'trailing slash': `${real}/`, dot: `${real}/.`, symlink: join(real, 'self'),
      // Only a case-insensitive disk has a second spelling of the same folder.
      'letter case': existsSync(upper) ? upper : real,
    };
    let prompts = 0;
    const b = bindDeleteTurn(binding(async () => {
      prompts++;
      return { approved: true, allowDirectoryForTurn: grants[spelling]! };
    }), new AbortController().signal);
    for (const name of ['a', 'b']) {
      const [action] = await prepareDeleteMessage([call(name)], b);
      expect(await action!(remove)).toMatchObject([{ status: 'deleted' }]);
    }
    expect(prompts).toBe(2);
  },
);

it('asks about raw commands and external targets independently of directory grants', async () => {
  const folder = realpathSync(root);
  const cards: DeleteApprovalProposal[] = [];
  const open = () => new NativeDeleteTurn({ requestApproval: async proposal => {
    cards.push(proposal);
    return { approved: true, allowDirectoryForTurn: folder };
  } }, 'turn', folder);
  const turn = open();
  const shell = (command: string) => ({ kind: 'shell' as const, command, cwd: folder });
  for (const command of ['git status', 'ls -la', 'npm test']) expect(await turn.decide(command, shell(command))).toBeUndefined();
  expect(cards).toEqual([]);
  expect(await turn.decide('first', shell('rm a'))).toBeUndefined();
  expect(await turn.decide('second', shell('rm *'))).toBeUndefined();
  expect(await turn.decide('third', shell('rm b'))).toBeUndefined();
  expect(cards).toHaveLength(2);
  expect(await turn.decide('external', shell('rm ../external'))).toBeUndefined();
  turn.end();
  const next = open();
  expect(await next.decide('next', shell('rm *'))).toBeUndefined();
  expect(await next.decide('resolved', shell('rm a'))).toBeUndefined();
  expect(cards.map(card => card.mode)).toEqual(['targets', 'raw-command', 'targets', 'raw-command', 'targets']);
});

it('checks each serial sibling against the message the person approved', async () => {
  const cards: DeleteApprovalProposal[] = [];
  const turn = new NativeDeleteTurn({ requestApproval: async proposal => {
    cards.push(proposal);
    return { approved: true };
  } }, 'turn', root);
  const command = (name: string) => ({ kind: 'shell' as const, command: 'rm ' + name, cwd: root });
  for (const id of ['a', 'b']) turn.observe([{ id, operation: command(id) }], 'message');
  expect(await turn.decide('a', command('a'))).toBeUndefined();
  writeFileSync(path('b'), 'changed');
  expect(await turn.decide('b', command('b'))).toContain('changed');
  expect(cards).toHaveLength(1);
});
