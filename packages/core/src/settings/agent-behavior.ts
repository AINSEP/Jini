import type { SettingsRepoPort } from "./ports.js";
import { getEffective } from "./settings.js";
import type { SettingScopeContext } from "./types.js";

export const AGENT_BEHAVIOR_NAMESPACE = "core.agentBehavior";

export const AGENT_BEHAVIOR_SWITCHES = [
  {
    key: "askBeforeBrowserPosting",
    label: "Ask before posting through the AI tool's own browser",
    defaultValue: true,
  },
  {
    key: "allowBuiltInTools",
    label: "Let the AI use its own built-in tools",
    defaultValue: true,
  },
  {
    key: "allowDesktopControl",
    label: "Let agents control the desktop app",
    defaultValue: false,
  },
  {
    key: "allowTerminalTool",
    label: "Let the assistant open terminal sessions",
    defaultValue: false,
  },
  {
    // Off by default: a run that can not show the delete approval card is refused.
    key: "allowDeleteWithoutApproval",
    label: "Let the AI delete without asking when the delete approval card cannot be shown",
    defaultValue: false,
  },
  {
    // Off by default. Skips the delete card itself; pay and send cards still ask.
    key: "allowDeleteWithoutAsking",
    label: "Let the AI delete without asking first",
    defaultValue: false,
  },
  {
    key: "reuseExistingItem",
    label: "Reuse an existing item instead of making a new one",
    defaultValue: true,
  },
] as const;

export type AgentBehaviorKey = typeof AGENT_BEHAVIOR_SWITCHES[number]["key"];
export type AgentBehaviorSettings = Readonly<Record<AgentBehaviorKey, boolean>>;

/** Resolve the same user layer that the settings tab and settings tools edit. */
export async function readAgentBehaviorSettings({ repo, scopeContext }: {
  repo: SettingsRepoPort;
  scopeContext: SettingScopeContext;
}): Promise<AgentBehaviorSettings> {
  const entries = await Promise.all(AGENT_BEHAVIOR_SWITCHES.map(async ({ key, defaultValue }) => {
    const setting = await getEffective({ deps: { repo }, namespace: AGENT_BEHAVIOR_NAMESPACE, key, scopeContext });
    const value = setting?.value;
    return [key, typeof value === "boolean" ? value : defaultValue] as const;
  }));
  return Object.fromEntries(entries) as AgentBehaviorSettings;
}
