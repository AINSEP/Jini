import { spawnSync } from 'node:child_process';

const [checks, ...args] = process.argv.slice(2);
const commands = checks.split(' ::: ');
const forwarded = args.map(arg => process.platform === 'win32'
  ? '"' + arg.replaceAll('"', '""') + '"'
  : "'" + arg.replaceAll("'", "'\\''") + "'").join(' ');

for (const [index, command] of commands.entries()) {
  const invocation = index === commands.length - 1 && forwarded ? command + ' ' + forwarded : command;
  const result = spawnSync(invocation, { shell: true, stdio: 'inherit' });
  if (result.error) console.error(result.error.message);
  if (result.status !== 0) process.exitCode = 1;
}
