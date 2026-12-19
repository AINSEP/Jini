#!/usr/bin/env node
import { driverCommand } from '../external-driver/client.js';

try {
  const { ok, value } = await driverCommand(process.argv.slice(2), process.env);
  process.stdout.write(JSON.stringify(value) + '\n');
  if (!ok) process.exitCode = 1;
} catch (error) {
  // Never serialize network errors, tokens or fragments of malformed input.
  const reason = error instanceof Error ? error.message : '';
  const known = ['invalid_step', 'invalid_command', 'invalid_ticket', 'set_JINI_DRIVER_RUN_ID'];
  const code = known.includes(reason) ? reason : 'driver_unavailable_or_invalid_input';
  process.stdout.write(JSON.stringify({ error: code }) + '\n');
  process.exitCode = 1;
}
