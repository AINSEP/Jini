import {
  createBashToolDefinition, createLocalBashOperations, createLocalPowerShellOperations,
  createPowerShellToolDefinition, type BashOperations, type SettingsManager, type ToolDefinition,
} from '@earendil-works/pi-coding-agent';
import { classifyDeleteShell, NativeDeleteTurn } from '@jini-ai/agent-runtime';
import type { DeleteApprovalPort } from '@jini-ai/core/contracts/agents/live-chat-session';

export const unattendedDelete: DeleteApprovalPort = {
  async requestApproval() {
    return { approved: false, reason: 'Nobody is watching this run. Delete from a chat where someone can approve the action.' };
  },
};

function guardedOperations(operations: BashOperations, deletes: NativeDeleteTurn, apiKey: string): BashOperations {
  return {
    async exec(command, cwd, options) {
      if (classifyDeleteShell(command).mode !== 'pass') {
        const reason = await deletes.decide('', { kind: 'shell', command, cwd }, options.signal);
        if (reason) throw new Error(reason);
      }
      // Hosts may have obtained the credential from their own environment before calling us.
      const env = Object.fromEntries(Object.entries(options.env ?? process.env).filter(
        ([name, value]) => !name.includes(apiKey) && !value?.includes(apiKey),
      ));
      return operations.exec(command, cwd, { ...options, env });
    },
  };
}

export function shellTools(cwd: string, settings: SettingsManager, deletes: NativeDeleteTurn, apiKey: string): ToolDefinition[] {
  const path = settings.getShellPath();
  const prefix = settings.getShellCommandPrefix();
  const options = {
    ...(path ? { shellPath: path } : {}),
    ...(prefix ? { commandPrefix: prefix } : {}),
  };
  return [
    createBashToolDefinition(cwd, { ...options, operations: guardedOperations(createLocalBashOperations(options), deletes, apiKey) }),
    createPowerShellToolDefinition(cwd, {
      ...(prefix ? { commandPrefix: prefix } : {}),
      operations: guardedOperations(createLocalPowerShellOperations(), deletes, apiKey),
    }),
  ] as ToolDefinition[];
}
