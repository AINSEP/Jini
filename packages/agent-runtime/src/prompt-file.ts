/**
 * @module prompt-file
 *
 * Stages a composed prompt to a temp file for adapters that declare
 * `promptViaFile: true`. Ported from OD's
 * `apps/daemon/src/runtimes/prompt-file.ts` with one de-branding
 * change: the temp-dir prefix was `od-${def.id}-...`; now
 * `agent-runtime-${def.id}-...`.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PreparedPromptFile, RuntimeAgentDef } from '@jini-ai/core/contracts/agents';


export async function preparePromptFileForAgent({ def, prompt, label }: { def: RuntimeAgentDef | null | undefined; prompt: string; label: string }, _optional: Record<string, never> = {}
): Promise<PreparedPromptFile | null> {
  if (!def?.promptViaFile) return null;

  const safeLabel = label.replace(/[^a-zA-Z0-9_.-]/g, '-').slice(0, 80) || 'prompt';
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `agent-runtime-${def.id}-${safeLabel}-`));
  const filePath = path.join(dir, 'prompt.md');
  const cleanup = async () => { await fs.rm(dir, { recursive: true, force: true }); };
  try {
    await fs.writeFile(filePath, prompt, { encoding: 'utf8', mode: 0o600 });
  } catch (error) {
    try {
      await cleanup();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Prompt staging and cleanup failed.', { cause: error });
    }
    throw error;
  }

  return { path: filePath, cleanup };
}
