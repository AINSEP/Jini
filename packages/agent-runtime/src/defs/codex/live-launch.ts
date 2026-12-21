const CONFIG_FLAGS: readonly string[] = ['-c', '--disable', '--enable'];
const EXEC_ONLY_FLAGS: readonly string[] = ['--json', '--skip-git-repo-check'];
const TURN_FLAGS: readonly string[] = ['-i', '--image', '-C', '--cd'];
const CONFIG_KEYS: Readonly<Record<string, string>> = { '--sandbox': 'sandbox_mode', '--model': 'model' };

function appServerFlag(flag: string, value: string) {
  if (CONFIG_FLAGS.includes(flag)) return [flag, value];
  const key = CONFIG_KEYS[flag];
  return key ? ['-c', `${key}=${JSON.stringify(value)}`] : undefined;
}

function skipExecToken(flag: string, state: { awaitingResume: boolean }) {
  if (EXEC_ONLY_FLAGS.includes(flag)) return true;
  if (!state.awaitingResume || flag.startsWith('-')) return false;
  // The daemon appends developer-instruction config after the positional resume ID.
  state.awaitingResume = false;
  return true;
}

function collectOption({ flag, value, args, writable }: { flag: string; value: string; args: string[]; writable: string[] }) {
  // Attachments and cwd travel through RPC and the spawn cwd.
  if (TURN_FLAGS.includes(flag)) return true;
  if (flag === '--add-dir') { writable.push(value); return true; }
  const translated = appServerFlag(flag, value);
  // Unfamiliar exec flags retain the original invocation.
  if (!translated) return false;
  args.push(...translated);
  return true;
}

function translateExecFlags(argv: readonly string[], awaitingResume: boolean) {
  const args = ['app-server'];
  const writable: string[] = [];
  const state = { awaitingResume };
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index]!;
    if (skipExecToken(flag, state)) continue;
    const value = argv[index + 1];
    if (value === undefined || !collectOption({ flag, value, args, writable })) return;
    index++;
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
