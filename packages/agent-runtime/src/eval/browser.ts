import type { ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stopLaunchedChild, stopProcesses } from '@jini-ai/platform/process';

// Chromium revision 1255 shipped with Playwright 1.65.2 in the workspace lock.
export const EVAL_CHROMIUM_VERSION = '159.0.8154.6';

interface BrowserContext {
  browser(): { version(): string } | null;
  close(): Promise<void>;
}

async function stop(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const registered = stopLaunchedChild({ child });
  if (registered) return registered;
  const result = await stopProcesses([child.pid]);
  if (result.remainingPids.length) throw new Error('An evaluation process did not exit.');
}

/** Inject Playwright chromium. Track only helper processes owned by this run. */
export async function withEvalBrowser<Context extends BrowserContext, Result>({ chromium, run }: {
  chromium: { launchPersistentContext(profile: string): Promise<Context> };
  run: (context: Context, track: (child: ChildProcess) => void) => Promise<Result>;
}, _options = {}): Promise<Result> {
  const profile = await mkdtemp(join(tmpdir(), 'eval-profile-'));
  const children = new Set<ChildProcess>();
  let context: Context | undefined;
  try {
    context = await chromium.launchPersistentContext(profile);
    if (context.browser()?.version() !== EVAL_CHROMIUM_VERSION) {
      throw new Error(`Install Chromium ${EVAL_CHROMIUM_VERSION} with Playwright 1.65.2 for evaluations.`);
    }
    return await run(context, child => { children.add(child); });
  } finally {
    try {
      await context?.close();
    } finally {
      try {
        await stopChildren(children);
      } finally {
        await rm(profile, { recursive: true, force: true, maxRetries: 3 });
      }
    }
  }
}

async function stopChildren(children: Set<ChildProcess>) {
  const results = await Promise.allSettled([...children].map(stop));
  const errors = results.filter(result => result.status === 'rejected');
  if (errors.length) throw new AggregateError(errors.map(error => error.reason), 'Evaluation cleanup failed.');
}
