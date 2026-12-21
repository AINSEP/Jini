const CONFIG_FLAGS = new Set(['-c', '--disable', '--enable']);
const EXEC_ONLY_FLAGS = new Set(['--json', '--skip-git-repo-check']);
const TURN_FLAGS = new Set(['-i', '--image', '-C', '--cd']);
const CONFIG_KEYS: Readonly<Record<string, string>> = { '--sandbox': 'sandbox_mode', '--model': 'model' };

function appServerFlag(flag: string, value: string) {
  if (CONFIG_FLAGS.has(flag)) return [flag, value];
  const key = CONFIG_KEYS[flag];
  return key ? ['-c', `${key}=${JSON.stringify(value)}`] : undefined;
}

function isResumeOperand(flag: string, awaitingResume: boolean) {
  return awaitingResume && !flag.startsWith('-');
}

function translateExecFlags(argv: readonly string[], awaitingResume: boolean) {
  const args = ['app-server'];
  const writable: string[] = [];
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index]!;
    if (EXEC_ONLY_FLAGS.has(flag)) continue;
    // The daemon appends developer-instruction config after the positional resume ID.
    if (isResumeOperand(flag, awaitingResume)) { awaitingResume = false; continue; }
    const value = argv[++index]!;
    // Attachments and cwd travel through RPC and the spawn cwd.
    if (TURN_FLAGS.has(flag)) continue;
    if (flag === '--add-dir') { writable.push(value); continue; }
    const translated = appServerFlag(flag, value);
    // Unfamiliar exec flags retain the original invocation.
    if (!translated) return;
    args.push(...translated);
  }
  // The registry compares the effective writable roots separately because exec resume
  // omits the create-only flag. Keep the first thread's roots for the reused process.
  const roots = writable.length ? ['-c', `sandbox_workspace_write.writable_roots=${JSON.stringify(writable)}`] : [];
  return { args: [...args, ...roots], comparable: args };
}

/** Translate the exec invocation while retaining its policy and feature overrides. */
export function launchCodexAppServer({ argv }: { argv: readonly string[] }) {
  if (argv[0] !== 'exec') return;
  const resume = argv[1] === 'resume';
  const launch = translateExecFlags(argv.slice(resume ? 2 : 1), resume);
  if (launch) return { ...launch, setOwner() {} };
}
