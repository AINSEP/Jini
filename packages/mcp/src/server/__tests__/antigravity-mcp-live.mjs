import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER = 'jini_smoke';
const TOOL = 'read_nonce';
const entrypoint = fileURLToPath(import.meta.url);

class SmokeFailure extends Error {
  constructor(hint) {
    super(hint);
    this.hint = hint;
  }
}

function check(condition, hint) {
  if (!condition) throw new SmokeFailure(hint);
}

function parseJson({ text, hint }) {
  try {
    return JSON.parse(text);
  } catch {
    throw new SmokeFailure(hint);
  }
}

function assertRegistration() {
  const config = join(homedir(), '.gemini/config/mcp_config.json');
  check(existsSync(config), 'The normal HOME has no agy MCP registry. Register the canary first.');
  const registry = parseJson({ text: readFileSync(config, 'utf8'), hint: 'The agy MCP registry is not valid JSON.' });
  const entry = registry?.mcpServers?.[SERVER];
  check(entry?.command === process.execPath, 'Register the canary using the current Node executable.');
  check(Object.keys(entry.env ?? {}).length === 0 && entry.disabled !== true, 'Use an enabled, env-free registration.');
  check(entry.args?.length === 2 && entry.args[0] === entrypoint && entry.args[1] === '--connector',
    'The registration must point to this script in connector mode.');
}

function assertNativeExchange({ receipts, result, nonce }) {
  check(existsSync(receipts), 'agy did not finish the MCP initialize handshake.');
  const methods = readFileSync(receipts, 'utf8').trim().split('\n');
  check(methods[0] === 'initialize', 'The MCP handshake must precede tool discovery.');
  const listed = methods.indexOf('tools/list');
  const called = methods.indexOf('tools/call');
  check(listed > 0, 'agy did not list the canary tools.');
  check(called > listed && called === methods.lastIndexOf('tools/call'),
    'agy must make exactly one read-only canary call. Check the existing MCP permissions.');
  check(result.status === 0, 'agy did not finish print mode successfully.');
  const reply = parseJson({ text: result.stdout, hint: 'agy did not write a print-mode JSON result. Check CLI sign-in.' });
  check(reply?.status === 'SUCCESS' && typeof reply.response === 'string' && reply.response.includes(nonce),
    'The print-mode answer did not contain the inherited canary value.');
}

function runSmoke() {
  assertRegistration();
  const cwd = mkdtempSync(join(tmpdir(), 'jini-agy-smoke-'));
  try {
    const nonce = randomUUID();
    const receipts = join(cwd, 'receipts');
    // The connector receives a per-run value only by inheriting agy's environment.
    const result = spawnSync('agy', ['--allowed-mcp-server-names', SERVER, '--output-format', 'json', '-p',
      `Call the ${SERVER} MCP tool ${TOOL} exactly once with no arguments. Use no other tools. Reply with the value it returns.`], {
      cwd, env: { ...process.env, JINI_AGY_SMOKE_NONCE: nonce, JINI_AGY_SMOKE_RECEIPTS: receipts },
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 120_000, killSignal: 'SIGKILL', maxBuffer: 262_144,
    });
    // Never print subprocess output or the native error. It can contain OAuth URLs or config.
    check(!result.error, 'agy could not be started or exceeded the smoke-check limits.');
    assertNativeExchange({ receipts, result, nonce });
    console.log('PASS: agy initialized MCP, listed tools, and completed one read-only call with inherited environment.');
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
}

try {
  if (process.argv[2] === '--connector') {
    const { serveCanary } = await import('./antigravity-mcp-live.fixture.mjs');
    await serveCanary({ toolName: TOOL, env: process.env });
  } else if (process.argv[2] === '--run') {
    runSmoke();
  } else {
    console.log('Pass --run to start the native MCP smoke check. See the MCP package README for setup.');
  }
} catch (error) {
  // Assertion copy above is fixed. Never display native output, config paths, or runtime exceptions.
  const expectation = error instanceof SmokeFailure ? error.hint : undefined;
  console.error(expectation ?? 'agy MCP smoke could not complete. Check the CLI, its registration, and the Node setup.');
  process.exitCode = 1;
}
