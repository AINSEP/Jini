import type { ExternalDriverPort } from '@jini-ai/core/contracts/agents';
import type { AgentExecutorRunInput } from './contracts.js';
import type { ExecutorScope } from './launch.js';
import { observeRunOutput } from './run-output.js';

type Outcome = Awaited<ReturnType<ExternalDriverPort['run']>> | 'failed';

async function settle(scope: ExecutorScope, runId: string, outcome: Outcome, output: ReturnType<typeof observeRunOutput>) {
  const { lifecycle } = scope;
  const status = outcome === 'completed' ? 'succeeded' : outcome === 'cancelled' ? 'cancelled' : 'failed';
  if (status === 'failed') {
    // A transport exception may contain a prompt, filesystem path or credential.
    const error = outcome === 'timeout'
      ? { code: 'EXTERNAL_DRIVER_TIMEOUT', message: 'External driver turn timed out.' }
      : { code: 'EXTERNAL_DRIVER_FAILED', message: 'External driver turn failed. Check the test host and bridge.' };
    await lifecycle.emit({ runId, input: { event: 'error', data: { error, message: error.message } } })
      .catch(() => scope.logger.warn({ message: 'External driver error event could not be delivered.' }));
  }
  const final = await output.settle({ status });
  await lifecycle.finish({ runId, status: final, code: final === 'succeeded' ? 0 : null, signal: null, resumable: false });
}

/** Same asynchronous handoff as a CLI. Only the run lifecycle publishes output and owns termination. */
export async function dispatchExternalDriver({ scope, input, system }: {
  scope: ExecutorScope; input: AgentExecutorRunInput; system: string | null | undefined;
}): Promise<void> {
  const { runId, prompt } = input;
  const { lifecycle, agentRuntime: { externalDriver } } = scope;
  if (!externalDriver) return scope.failBeforeSpawn({ runId, code: 'EXTERNAL_DRIVER_DISABLED', message: 'External driver is disabled.' });

  scope.warm?.reportExternalDriver(input);
  const controller = new AbortController();
  const { signal } = controller;
  const cancel = lifecycle.onCancelRequested({ runId, listener: () => controller.abort() });
  const output = observeRunOutput({ lifecycle, runId, agentName: 'External driver' });
  void lifecycle.waitForTerminal({ runId }, { signal }).then(() => controller.abort(), () => {});
  scope.warm?.settlePrompt({ runId, delivered: true });
  const work = async (): Promise<Outcome> => {
    try {
      return await externalDriver.run({
        runId, prompt, system, signal, bridge: scope.options.mcpJsonInjection,
        onText: async delta => {
          signal.throwIfAborted();
          await lifecycle.emit({ runId, input: { event: 'agent', data: { type: 'text_delta', delta } } });
        },
      });
    } catch { return 'failed'; }
  };
  void work().then(outcome => settle(scope, runId, signal.aborted ? 'cancelled' : outcome, output))
    .finally(() => { cancel(); controller.abort(); })
    .catch(() => scope.logger.warn({ message: 'External driver run could not be settled.' }));
}
