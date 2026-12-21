import { ToolInputError, type ToolRegistration } from '@jini-ai/core';

/** App-scoped settings port shared by host UI and agent tools. */
export interface PersonalCliToolsSettings {
  get(): { enabled: boolean };
  set(input: { enabled: boolean }): Promise<{ enabled: boolean }>;
}

function personalCliEnabled(input: unknown): boolean {
  // Reject extra keys so a tool caller cannot supply another app or user as the target.
  if (!input || typeof input !== 'object' || Object.keys(input).length !== 1 ||
      !('enabled' in input) || typeof input.enabled !== 'boolean') {
    throw new ToolInputError({ message: 'PERSONAL_CLI_TOOLS_INVALID_INPUT: Pass { enabled: boolean }.' });
  }
  return input.enabled;
}

/** Register the ordinary settings read/write tools with the app's existing tool catalog. */
export function createPersonalCliToolsRegistrations(settings: PersonalCliToolsSettings): readonly ToolRegistration[] {
  return [{
    descriptor: {
      id: 'get_personal_cli_tools',
      purpose: 'Read whether this app uses your personal CLI tools, MCP servers, settings and memory.',
      description: `Read the Use personal settings switch for this app.
Use when: The user asks whether the chat can use their personal CLI tools, MCP servers, settings or memory.
Don't use when: The user wants the capabilities of the already-running turn. Use chat_settings_get for that.
Arguments: Pass an empty object or omit the input.
Returns: { enabled }, the app preference for subsequent launches.
Side effects: None.
Fails when: The input contains arguments or the app setting cannot be read.`,
      keywords: 'personal tools, my MCP, my memory, isolate, CLI isolation',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      readOnly: true, sideEffects: 'none', requiresConfirmation: false,
    },
    policy: { authorize: () => 'allow' },
    handler: async ({ input }) => {
      // This app preference does not accept caller-supplied scope selectors.
      if (input !== undefined && (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length)) {
        throw new ToolInputError({ message: 'PERSONAL_CLI_TOOLS_INVALID_INPUT: Pass an empty object.' });
      }
      return settings.get();
    },
  }, {
    descriptor: {
      id: 'set_personal_cli_tools',
      purpose: 'Turn your personal CLI tools, MCP servers, settings and memory on or off for this app.',
      description: `Change the Use personal settings switch for this app.
Use when: The user asks to stop using personal tools, isolate the CLI, stop using my MCP or my memory, or restore their personal settings.
Don't use when: The user wants to change the permissions of an individual tool or just check the current preference.
Arguments: Pass { enabled }, with false for app-scoped CLI settings and true for personal settings.
Returns: { enabled }, the stored preference for subsequent launches.
Side effects: Persists the app preference. Live chats retire their current process after any active turn and launch with the updated setting on the next turn.
Fails when: enabled is missing or is not a boolean, or the app setting cannot be saved.`,
      keywords: 'personal tools, my MCP, my memory, isolate, CLI isolation',
      inputSchema: { type: 'object', properties: { enabled: { type: 'boolean' } }, required: ['enabled'], additionalProperties: false },
      readOnly: false, sideEffects: 'mutates-durable-state', requiresConfirmation: false,
    },
    policy: { authorize: () => 'allow' },
    handler: async ({ input }) => settings.set({ enabled: personalCliEnabled(input) }),
  }];
}
