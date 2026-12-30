import { ToolInputError, type ToolAuthorizationContext, type ToolExecutionContext, type ToolRegistration } from '@jini-ai/core';

const behaviorSettings = ['stopOnClose', 'alwaysOn', 'compactHistory', 'subagents'] as const;
export type ChatBehaviorSetting = typeof behaviorSettings[number];
export type ChatBehaviorValues = Partial<Record<ChatBehaviorSetting, boolean>>;

type Actor = Pick<ToolAuthorizationContext, 'principal' | 'run'>;
type Request = Actor & Pick<ToolExecutionContext, 'signal'>;
type Change = { setting: ChatBehaviorSetting; enabled: boolean };
type Decision = 'allow' | 'deny';

/** Uses the host's canonical settings and access rules. Omit settings unsupported by the host. */
export interface ChatBehaviorSettingsPort {
  authorize(input: Actor & { action: 'read' | 'write'; setting?: ChatBehaviorSetting }): Decision | Promise<Decision>;
  get(input: Request): ChatBehaviorValues | Promise<ChatBehaviorValues>;
  /** Save one setting atomically. The subagents key uses the existing native capability value. */
  set(input: Request & Change): ChatBehaviorValues | Promise<ChatBehaviorValues>;
}

function isRecord(input: unknown): input is Record<string, unknown> {
  return input !== null && typeof input === 'object' && !Array.isArray(input);
}

function isBehaviorSetting(value: unknown): value is ChatBehaviorSetting {
  return behaviorSettings.some(setting => setting === value);
}

/** Exactly `setting` and `enabled`: an extra or inherited key is refused rather than ignored. */
function isChangeShape(input: unknown): input is Record<string, unknown> {
  return isRecord(input) && Object.keys(input).length === 2 && Object.hasOwn(input, 'setting') &&
    Object.hasOwn(input, 'enabled');
}

function behaviorChange(input: unknown): Change {
  if (isChangeShape(input) && isBehaviorSetting(input.setting) && typeof input.enabled === 'boolean') {
    return { setting: input.setting, enabled: input.enabled };
  }
  throw new ToolInputError({ message: 'Pass a chat behavior setting and a boolean enabled value.' });
}

/** Register these tools in the authenticated host's ordinary tool catalog. */
export function createChatBehaviorRegistrations(settings: ChatBehaviorSettingsPort): readonly ToolRegistration[] {
  return [{
    descriptor: {
      id: 'chat_behavior_get',
      purpose: 'Read saved chat behavior settings.',
      description: `Reads the saved chat behavior choices available in the current host.
Use when: The user asks about stopping on close, Always on, compact chat history, or using multiple agents.
Don't use when: The user asks about the effective permissions of the current run. Use chat_settings_get.
Arguments: Pass an empty object or omit the input.
Returns: Available boolean settings keyed by stopOnClose, alwaysOn, compactHistory and subagents.
Side effects: None.
Fails when: The host denies the read or the input contains arguments.`,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      readOnly: true, sideEffects: 'none', requiresConfirmation: false,
    },
    policy: { authorize: ({ principal, run }) => settings.authorize({ principal, run, action: 'read' }) },
    handler: async ({ principal, run, input, signal }) => {
      if (input !== undefined && (!isRecord(input) || Object.keys(input).length !== 0)) {
        throw new ToolInputError({ message: 'chat_behavior_get takes no arguments.' });
      }
      signal.throwIfAborted();
      return settings.get({ principal, run, signal });
    },
  }, {
    descriptor: {
      id: 'chat_behavior_set',
      purpose: 'Change one saved chat behavior setting.',
      description: `Updates a chat behavior choice through the host after confirmation.
Use when: The user asks to change stopping on close, Always on, compact chat history, or using multiple agents.
Don't use when: The user only asks to inspect the saved choices. Use chat_behavior_get.
Arguments: Pass setting (stopOnClose, alwaysOn, compactHistory or subagents) and enabled (boolean).
Returns: Available saved chat behavior settings after the update.
Side effects: Saves one chat behavior preference.
Fails when: The setting is unsupported, permission or confirmation is denied, or the input is invalid.`,
      inputSchema: {
        type: 'object', properties: { setting: { type: 'string', enum: behaviorSettings }, enabled: { type: 'boolean' } },
        required: ['setting', 'enabled'], additionalProperties: false,
      },
      readOnly: false, sideEffects: 'mutates-durable-state', requiresConfirmation: true,
    },
    policy: { authorize: ({ principal, run, input }) =>
      settings.authorize({ principal, run, action: 'write', setting: behaviorChange(input).setting }) },
    handler: async ({ principal, run, input, signal }) => {
      signal.throwIfAborted();
      return settings.set({ principal, run, signal, ...behaviorChange(input) });
    },
  }];
}
