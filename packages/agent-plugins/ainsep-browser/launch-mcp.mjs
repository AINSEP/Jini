import { spawn } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

// The skill uses the bridge features available as of this protocol version.
const minimumBridgeVersion = 14;
const setup =
  'Get AINSEP from https://github.com/AINSEP/ainsep-in-browsers. With Node.js 22 or newer, run npm ci and npm run build:dev, ' +
  'load or reload the built extension, then run node src/companion/ainsep.mjs install <extension-id> for your browser.';

function discoveryPath({ platform, localAppData, home }) {
  if (platform === 'win32') {
    return path.join(localAppData || path.join(home, 'AppData', 'Local'), 'ainsep', 'companion.json');
  }
  return path.join(home, '.local', 'share', 'ainsep', 'companion.json');
}

function isExecutablePath(value) {
  return typeof value === 'string' && !value.includes('\0') && path.isAbsolute(value);
}

function parseRegistration(json) {
  let record;
  try {
    record = JSON.parse(json);
  } catch {
    return { problem: 'Invalid AINSEP companion discovery file.' };
  }
  // Read only schema 1, whose paths are complete arguments rather than shell fragments.
  if (record?.schema !== 1 || !isExecutablePath(record.node) || !isExecutablePath(record.entry)) {
    return { problem: 'Invalid AINSEP companion discovery file.' };
  }
  if (!Number.isInteger(record.bridgeVersion) || record.bridgeVersion < minimumBridgeVersion) {
    return { problem: `Update AINSEP. This plugin needs bridge version ${minimumBridgeVersion} or later.` };
  }
  return { node: record.node, entry: record.entry };
}

async function entryProblem({ entry, inspect }) {
  // Detect a moved install before Node can write a module-not-found stack to stderr.
  const missing = 'The registered AINSEP companion entry file is missing.';
  try {
    return (await inspect(entry)).isFile() ? undefined : missing;
  } catch (error) {
    return error?.code === 'ENOENT' ? missing : 'The registered AINSEP companion entry file could not be accessed.';
  }
}

async function discover({ file, read, inspect }) {
  let json;
  try {
    json = await read(file, 'utf8');
  } catch (error) {
    return { problem: error?.code === 'ENOENT'
      ? 'No AINSEP companion is registered.'
      : 'Could not read the AINSEP companion discovery file.' };
  }
  const registration = parseRegistration(json);
  if (registration.problem) return registration;
  const problem = await entryProblem({ entry: registration.entry, inspect });
  return problem ? { problem } : registration;
}

function run({ registration, start, runtime, fail }) {
  const { node, entry } = registration;
  // Use the registered executable directly and leave stdout to the MCP protocol.
  const child = start(node, [entry, 'mcp', ...runtime.argv.slice(2)], { stdio: 'inherit' });
  const interrupt = () => child.kill('SIGINT');
  const terminate = () => child.kill('SIGTERM');
  runtime.on('SIGINT', interrupt);
  runtime.on('SIGTERM', terminate);
  let failed = false;
  child.once('error', () => {
    failed = true;
    fail('Could not start the registered Node executable for AINSEP.');
  });
  child.once('close', (code) => {
    runtime.off('SIGINT', interrupt);
    runtime.off('SIGTERM', terminate);
    if (!failed) runtime.exitCode = code ?? 1;
  });
}

const file = discoveryPath({ platform: process.platform, localAppData: process.env.LOCALAPPDATA, home: homedir() });
const registration = await discover({ file, read: readFile, inspect: stat });
const fail = (problem) => {
  console.error(`${problem}\n${setup}`);
  process.exitCode = 1;
};
if (registration.problem) fail(registration.problem);
else run({ registration, start: spawn, runtime: process, fail });
