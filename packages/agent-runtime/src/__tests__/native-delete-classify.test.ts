import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeleteApprovalPort, DeleteApprovalProposal } from '../delete-approval.js';
import { createNativeDeleteHook } from '../native-delete-hook.js';
import { findDelete } from '../native-delete-detect.js';
import { classifyDeleteShell } from '../native-delete-policy.js';

const ordinary = [
  'git log', 'git log --oneline -20', 'cd x && ls', 'grep "x" file', 'node s.js', 'npm run build', 'mkdir a',
  'ffmpeg -i a b', 'ls', 'pwd', 'whoami', 'cat a', 'git status', 'npm test',
  'git diff', 'git commit -m "remove rm"', 'git push origin main', 'git checkout -b topic', 'git checkout -- a',
  'npm install', 'pnpm install', 'npm uninstall left-pad', 'node',
  'python script.py', 'python3 -c "print(1)"', 'node -e "console.log(1)"', 'perl -e "print 1"', 'ruby -e "puts 1"',
  'curl -sS https://example.test -o out', 'tar -czf a.tgz dir', 'sed -i s/a/b/ file', 'tee a', 'cp a b',
  'mv a b', 'mkdir -p a/b', 'chmod +x a', 'cat a | grep b | sort -u > c', 'echo x > a', 'echo x >| a', 'echo x >> a',
  ': > a', 'truncate -s 0 a', 'dd if=a of=b', 'shred a', 'sh -c "ls"', 'bash script.sh', 'bash -c "echo hi"',
  'eval "ls"', 'find . -name a', 'find . -exec grep x {} +', 'rsync -a a/ b/', 'xargs grep rm',
  'sudo apt-get update', 'env A=1 node s.js', 'command -v rm', 'timeout 5 npm test', 'python -c pass',
  'cat <<EOF > notes\nrm a\nEOF', "cat <<'EOF'\n$(rm a)\nEOF", 'set -e\ncd x\nfor f in *.txt; do\n  cat "$f"\ndone',
  'if [ -f a ]; then\n  cp a b\nfi', 'python3 - <<EOF\nitems.remove(1)\nEOF', 'powershell -Command "Get-ChildItem"',
 'Get-ChildItem -Recurse', 'npm rm left-pad', 'bash -s arg <<EOF\necho ok\nEOF', 'bash -c \'echo "rm a"\'',
  'python -c "print(\'rm a\')"', 'Write-Host "a`n"; Get-Item x', 'x=$(date); echo "$x"', 'case $x in a) echo b;; esac',
];

// Text that only mentions a delete.
const mentions = [
  'echo "rm x"', "echo 'rm -rf /'", 'echo rm', 'grep rm file', 'grep -r "rm -rf" .', 'git log --grep=rm',
  'cat rm.txt', 'ls rm', '# rm a', 'ls # && rm a', 'git status # then rm -rf x', 'printf "%s" rmdir',
  'git commit -m "run rm a && ls"', './rm.sh', 'git clean -n', 'git clean -ndx', 'git clean --dry-run -d',
  'git rm --cached a', 'git rm -n a', 'echo "unterminated', 'grep "\\brm\\b file', 'vim del.ts',
];

const deletes = [
  // the programs
  'rm a', 'rm -rf a', 'rmdir a', 'unlink a', 'shred -u a', 'shred -zu a', 'shred --remove a', 'git clean -fd',
  'git clean -f -e node_modules', 'git rm a', 'git -C sub rm -r a', 'git worktree remove ../x', 'find . -delete',
  'find . -name "*.o" -exec rm {} \\;', 'find . -execdir rm -f {} +', 'find . -ok rmdir {} \\;',
  'find . -exec sh -c \'rm "$1"\' _ {} \\;', 'rsync -a --delete a/ b/', 'rsync --delete-after a b', 'rsync --del a b',
  'rimraf dist', 'npx rimraf dist', 'pnpm exec rimraf dist', 'trash a', 'gio trash a',
  'git reset --hard', 'git restore a',
  // PowerShell and cmd
  'Remove-Item a', 'remove-item -Recurse -Force a', 'ri a', 'del a', 'erase a', 'rd /s /q a', 'DEL a',
  'powershell -Command "Remove-Item a"', 'pwsh -c "del a"', 'cmd /c del a', 'cmd.exe /c "rd /s /q a"',
  'Get-ChildItem | Remove-Item', 'ls | ForEach-Object { Remove-Item $_ }', 'if (Test-Path a) { Remove-Item a }',
  '[System.IO.File]::Delete("a")',
  `powershell -EncodedCommand ${Buffer.from('Remove-Item a', 'utf16le').toString('base64')}`,
  // position
  'cd x && rm a', 'ls; rm a', 'false || rm a', 'sleep 1 & rm a', 'ls\nrm a', 'ls | rm a', 'ls |& rm a',
  '(rm a)', '{ rm a; }', 'echo $(rm a)', 'echo "`rm a`"', 'echo "$(rm a)"', 'x=$(rm a)', 'echo ${x:-$(rm a)}',
  'diff <(rm a) b', 'cat > $(rm a)', 'cat <<EOF\n$(rm a)\nEOF', 'echo $((1 + $(rm a; echo 1)))',
  'for f in a b; do rm "$f"; done', 'ls | while read f; do rm "$f"; done', 'if true; then rm a; fi',
  'case x in a) rm a;; esac', 'f() { rm a; }; f', '! rm a', 'FOO=1 rm a', 'rm a 2>/dev/null', '>log rm a',
  // names and prefixes
  '\\rm a', "'rm' a", '"rm" a', "r''m a", '/bin/rm a', '/usr/bin/rm -f a', 'sudo rm a', 'sudo -u bob rm a',
  'sudo -Eu bob rm a', 'env A=1 rm a', 'env -i rm a', 'env -S "rm a"', 'command rm a', 'builtin rm a',
  'exec rm a', 'nohup rm a', 'time rm a', 'time -p rm a', 'nice -n 5 rm a', 'timeout 5 rm a', 'stdbuf -oL rm a',
  'xargs rm', 'ls | xargs -0 rm -f', 'ls | xargs -n 1 rm', 'ls | xargs -I{} rm {}', 'busybox rm a',
  'flock /tmp/lock rm a', 'flock /tmp/lock -c "rm a"', 'RM=rm; $RM a', '$(which rm) a', 'watch -n 1 rm a',
  // nested shells
  "sh -c 'rm a'", 'bash -c "cd x && rm a"', "zsh -c 'rm a'", '/bin/bash -lc "rm a"', 'bash -o pipefail -c "rm a"',
  'sudo sh -c "rm a"', 'eval "rm a"', 'eval rm a', 'trap "rm a" EXIT', 'su bob -c "rm a"', 'ssh host "rm a"',
  'bash <<EOF\nrm a\nEOF', "sh <<'EOF'\ncd x\nrm a\nEOF", "cat <<'EOF' | sh\nrm a\nEOF", 'echo "rm a" | bash',
  'bash <<< "rm a"', 'bash -s arg <<EOF\nrm a\nEOF', 'python - arg <<EOF\nimport os\nos.remove("a")\nEOF',
  'yarn rimraf dist', 'Write-Host "a`n"; Remove-Item x; Write-Host "b`n"',
  // inline interpreter code
  'python -c "import os; os.remove(\'a\')"', 'python3 -c "import shutil; shutil.rmtree(\'a\')"',
  'python -c "from pathlib import Path; Path(\'a\').unlink()"', 'python -c "from os import remove; remove(\'a\')"',
  'python3 -c "import os; os.system(\'rm a\')"', 'python3 -c "import subprocess; subprocess.run([\'rm\', \'a\'])"',
  'python3 - <<EOF\nimport os\nos.unlink("a")\nEOF', 'node -e "require(\'fs\').unlinkSync(\'a\')"',
  'node -e "require(\'fs\').rmSync(\'a\', { recursive: true })"', 'node --eval "fs.promises.rm(\'a\')"',
  'node -p "require(\'child_process\').execSync(\'rm a\')"', 'perl -e "unlink \'a\'"', 'ruby -e "File.delete(\'a\')"',
  'ruby -e "require \'fileutils\'; FileUtils.rm_rf(\'a\')"', 'php -r "unlink(\'a\');"',
  // text that cannot be parsed but names a delete
  'rm "a', 'echo $(rm a', 'if rm a', ') del a',
];

describe('which commands ask', () => {
  it.each([...ordinary, ...mentions])('passes %j', command => {
    expect(classifyDeleteShell(command)).toEqual({ mode: 'pass' });
  });
  it.each(deletes)('asks about %j', command => {
    expect(classifyDeleteShell(command).mode).not.toBe('pass');
  });
  it('lists targets only for one plain delete command', () => {
    expect(classifyDeleteShell('rm -rf a b')).toEqual({ mode: 'targets', paths: ['a', 'b'], splitPrefix: 'rm -rf' });
    for (const command of ['rm a && ls', 'sudo rm a', "rm 'a b'", 'rm a*', '/bin/rm a']) {
      expect(classifyDeleteShell(command)).toEqual({ mode: 'raw-command',
        reason: 'This command deletes files. The exact files cannot be worked out before it runs.' });
    }
  });
  it('says so when the text could not be read', () => {
    expect(classifyDeleteShell(') del a')).toEqual({ mode: 'raw-command',
      reason: 'This command names a delete command, and its text could not be read fully.' });
  });
  it('cannot see what a script deletes when run', () => {
    for (const command of ['node clean.js', 'python cleanup.py', './clean.sh', 'npm run clean', 'make clean']) {
      expect(classifyDeleteShell(command)).toEqual({ mode: 'pass' });
    }
  });
});

describe('the hook', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'delete-only-'));
    writeFileSync(join(root, 'a'), 'secret');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function hook(requestApproval: DeleteApprovalPort['requestApproval'], signal = new AbortController().signal, workspaceRoot = root) {
    return createNativeDeleteHook({ port: { requestApproval }, turnId: 'turn', signal, workspaceRoot });
  }

  it.each(['outside the workspace', 'after the turn ended', 'in a missing folder'])(
    'runs an ordinary command %s without asking', async situation => {
      const requestApproval = vi.fn<DeleteApprovalPort['requestApproval']>(async () => ({ approved: false }));
      const execute = vi.fn(async () => {});
      mkdirSync(join(root, 'work'));
      const controller = new AbortController();
      if (situation === 'after the turn ended') controller.abort();
      const cwd = situation === 'in a missing folder' ? join(root, 'none') : root;
      const operation = { kind: 'shell' as const, command: 'git log', cwd };
      expect(await hook(requestApproval, controller.signal, join(root, 'work'))(operation, execute)).toEqual([]);
      expect(execute).toHaveBeenCalledWith(operation, []);
      expect(requestApproval).not.toHaveBeenCalled();
    });

  it('still refuses a delete whose folder is outside the workspace', async () => {
    mkdirSync(join(root, 'work'));
    const execute = vi.fn(async () => {});
    const run = hook(async () => ({ approved: true }), undefined, join(root, 'work'));
    expect(await run({ kind: 'shell', command: 'rm a', cwd: root }, execute)).toMatchObject([{ code: 'INVALID_PATH' }]);
    expect(execute).not.toHaveBeenCalled();
  });

  it('runs shred once after approval, and refuses to shred through a link', async () => {
    const cards: DeleteApprovalProposal[] = [];
    const execute = vi.fn(async () => {});
    const run = hook(async proposal => { cards.push(proposal); return { approved: true }; });
    expect(await run({ kind: 'shell', command: 'shred -u a', cwd: root }, execute)).toMatchObject([{ status: 'deleted' }]);
    expect(execute).toHaveBeenCalledOnce();
    symlinkSync('a', join(root, 'link'));
    expect(await run({ kind: 'shell', command: 'shred -u link', cwd: root }, execute))
      .toMatchObject([{ code: 'INVALID_PATH', reason: expect.stringContaining('shred needs a regular file') }]);
    expect(execute).toHaveBeenCalledOnce();
    expect(cards).toHaveLength(1);
    expect(existsSync(join(root, 'a'))).toBe(true);
  });
});

describe('findDelete on flags, shell options and encoded commands', () => {
  const encoded = (text: string) => Buffer.from(text, 'utf16le').toString('base64');

  it.each([
    'git clean -fd', 'git clean -e node_modules -f', 'bash -o pipefail -c "rm a"', 'sh -x +o posix -c "rm a"',
    // Encoded text whose base64 form takes two, one and no padding characters.
    ...['rm a', 'rm ab', 'rm abc'].flatMap(text => [
      `pwsh -enc ${encoded(text)}`, `pwsh -enc ${encoded(text).replace(/=+$/, '')}`,
    ]),
  ])('flags the delete in %j', command => expect(findDelete(command)).toBe('delete'));

  it.each([
    'git clean -fdn', 'git clean -nfd', 'bash -o pipefail -c "ls"', 'sh -x script.sh', `pwsh -enc ${encoded('Get-Item a')}`,
  ])('leaves %j alone', command => expect(findDelete(command)).toBeUndefined());

  it('reads a very long flag word and encoded command quickly', () => {
    const started = performance.now();
    expect(findDelete(`git clean -${'n'.repeat(100_000)}1`)).toBe('delete');
    expect(findDelete(`pwsh -enc ${encoded(`${'ls; '.repeat(20_000)}rm a`)}`)).toBe('delete');
    // Generous for a slow runner; backtracking over the flag word alone takes far longer.
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
