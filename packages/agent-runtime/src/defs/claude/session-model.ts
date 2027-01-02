/** @file The model of a Claude Code session, from its transcript. Claude Code 2.1.346 writes the model it
 * asked for as `requestedModel` on each assistant line, with any `[1m]` suffix. `message.model` is what the
 * server answered with, so it is not used. */
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { RuntimeEnv } from '@jini-ai/core/contracts/agents';
import { parseJsonOrUndef } from '@jini-ai/core/contracts/storage';
import { absentWhen } from '@jini-ai/core/errors/idioms';
import { readFileEnd } from '../../bounded-file.js';
import { recordedModel } from '../../resumed-model.js';

const SESSION_ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const MAX_TAIL_BYTES = 4 * 1024 * 1024;
const MAX_PROJECTS = 5_000;

/** The session's transcript. Two projects can hold one id after a copy, and then neither is known to be it. */
async function transcriptPath(root: string, sessionId: string): Promise<string | undefined> {
  const entries = await absentWhen({ work: () => readdir(root, { withFileTypes: true }), codes: ['ENOENT'], kinds: [] });
  const projects = (entries ?? []).filter(entry => entry.isDirectory());
  if (projects.length > MAX_PROJECTS) return undefined;
  const found: string[] = [];
  for (const { name } of projects) {
    const path = join(root, name, `${sessionId}.jsonl`);
    if (await absentWhen({ work: () => stat(path), codes: ['ENOENT'], kinds: [] })) found.push(path);
  }
  return found.length === 1 ? found[0] : undefined;
}

function requestedModel(line: string): string | undefined {
  if (!line.includes('"requestedModel"')) return undefined;
  // A damaged line is skipped: the lines around it can still be read.
  const entry = parseJsonOrUndef({ s: line }) as { type?: unknown; isSidechain?: unknown; requestedModel?: unknown } | null | undefined;
  // A subagent's turns can run on another model.
  return entry?.type === 'assistant' && entry.isSidechain !== true ? recordedModel({ value: entry.requestedModel }) : undefined;
}

export async function readClaudeSessionModel({ sessionId, env }: { sessionId: string; env: RuntimeEnv }): Promise<string | undefined> {
  if (!SESSION_ID.test(sessionId)) return undefined;
  const home = env.CLAUDE_CONFIG_DIR?.trim() || join(env.HOME || homedir(), '.claude');
  const path = await transcriptPath(join(home, 'projects'), sessionId);
  if (path === undefined) return undefined;
  const { text, whole } = await readFileEnd({ path, maxBytes: MAX_TAIL_BYTES });
  // A line ends with a line break, so the first can be cut and the last still being written.
  for (const line of text.split('\n').slice(whole ? 0 : 1, -1).reverse()) {
    const model = requestedModel(line);
    if (model !== undefined) return model;
  }
  return undefined;
}
