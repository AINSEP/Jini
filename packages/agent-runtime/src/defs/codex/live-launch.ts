const CONFIG_FLAGS = new Set(['-c', '--disable', '--enable']);
const EXEC_ONLY_FLAGS = new Set(['--json', '--skip-git-repo-check']);
const TURN_FLAGS = new Set(['-i', '--image', '-C', '--cd']);

/** Translate the exec invocation while retaining its policy and feature overrides. */
export const launchCodexAppServer = ({ argv }: { argv: readonly string[] }) => {
  if (argv[0] !== 'exec') return;
  const resume = argv[1] === 'resume';
  const args = ['app-server'];
  const writable: string[] = [];
  const end = argv.length - Number(resume);
  for (let index = resume ? 2 : 1; index < end; index++) {
    const flag = argv[index]!;
    // Attachments and cwd travel through RPC and the spawn cwd.
    if (TURN_FLAGS.has(flag)) { index++; continue; }
    if (EXEC_ONLY_FLAGS.has(flag)) continue;
    const value = argv[++index];
    if (value === undefined) return;
    if (CONFIG_FLAGS.has(flag)) args.push(flag, value);
    else if (flag === '--sandbox') args.push('-c', `sandbox_mode=${JSON.stringify(value)}`);
    else if (flag === '--model') args.push('-c', `model=${JSON.stringify(value)}`);
    else if (flag === '--add-dir') writable.push(value);
    // Preserve unfamiliar exec flags by using the original invocation.
    else return;
  }
  // Exec's added roots become app-server workspace-write config.
  if (writable.length) args.push('-c', `sandbox_workspace_write.writable_roots=${JSON.stringify(writable)}`);
  return { args, comparable: args, setOwner() {} };
};
