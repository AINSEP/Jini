/** @file The tools that show and change the warning limits. The app keeps them; these never do. */
import { requireInputRecord, ToolInputError, type AgentToolDefinition } from "@jini-ai/core";
import type { RunawaySettings, RunawaySettingsStore } from "@jini-ai/core/contracts/observability-module";
import { changedRunawaySettings, DEFAULT_RUNAWAY_SETTINGS, InvalidRunawaySetting } from "./runaway/settings.js";

const number = (description: string) => ({ type: "number", description });
const properties: Record<keyof RunawaySettings, object> = {
  enabled: { type: "boolean", description: "false turns these warnings off; those going on are over." },
  repeatPerSecond: number("Calls of one name a second, at the least."),
  repeatMinutes: number("Minutes in a row the calls must keep that rate."),
  repeatEvenness: number("0 to 1: the quietest minute over the busiest, at the least."),
  repeatTimesUsual: number("How many times the usual rate of that name."),
  expected: { type: "array", items: { type: "string" }, description: "Names meant to repeat. Replaces the list." },
  cpuCores: number("Processor cores kept busy, at the least."),
  cpuMinutes: number("Busy minutes needed."),
  cpuWindowMinutes: number("The last minutes the busy ones are counted in."),
  freezesPerHour: number("Freezes within an hour."),
  memoryGrowthMb: number("Memory growth within an hour, in megabytes."),
  memoryLimitMb: number("Most memory the process may hold, in megabytes."),
  storageHourlyMb: number("Storage growth in each of 3 hours in a row, in megabytes."),
  storageJumpMb: number("Storage growth within an hour, in megabytes."),
  interruptAfterMinutes: number("How long one cause holds before it interrupts."),
};

export const readWarningSettingsTool: AgentToolDefinition = {
  name: "observability_read_warning_settings",
  purpose: "Show the limits for warnings about work that does not stop.",
  description: `Shows the limits this app uses to warn about repeating calls, a busy processor, freezes or growing memory or storage, and whether these warnings are on.
Use when: The user asks what the warning limits are or why the app warns when it does, or before changing the expected names.
Don't use when: You want to see the warnings themselves (use observability_read_warnings) or to change a limit (use observability_change_warning_settings).
Arguments: Takes no arguments; omit input or pass an empty object {}.
Returns: { settings }, the limits now in force.
Side effects: None.
Fails when: Input is not an object or has any field (ToolInputError), or the caller lacks system.read permission (OBSERVABILITY_FORBIDDEN).
Keywords: warning limits, threshold, sensitivity. Example requests: "when does the app warn me about memory?", "which names are expected to repeat?"`,
  sideEffects: "none", authorization: { permission: "system.read" },
  inputSchema: { type: "object", additionalProperties: false, properties: {} },
};

export const warningSettingsTool: AgentToolDefinition = {
  name: "observability_change_warning_settings",
  purpose: "Change the limits for warnings about work that does not stop.",
  description: `Changes when this app warns about repeating calls, a busy processor, freezes or growing memory or storage.
Use when: The user says the app warns too often or too late, wants these warnings on or off, or says that some repeated work is meant to run.
Don't use when: You only want to see the limits (use observability_read_warning_settings) or the warnings themselves (use observability_read_warnings). This does not stop any work.
Arguments: Give at least one field; only those given change. enabled, repeatPerSecond, repeatMinutes, repeatEvenness, repeatTimesUsual, expected, cpuCores, cpuMinutes, cpuWindowMinutes, freezesPerHour, memoryGrowthMb, memoryLimitMb, storageHourlyMb, storageJumpMb, interruptAfterMinutes. expected replaces the whole list, so read it with observability_read_warning_settings first and pass it with the added name.
Returns: { settings }, the limits now in force.
Side effects: Saves the changed limits in the app and applies them at once. It sends nothing outside.
Fails when: No field is given, a field is unknown or a value is out of range, so nothing changes (ToolInputError), or the caller lacks system.write permission (OBSERVABILITY_FORBIDDEN).
Keywords: warning limits, threshold, sensitivity. Example requests: "stop warning me about the health check", "warn me sooner about memory"`,
  sideEffects: "mutates-durable-state", authorization: { permission: "system.write" },
  inputSchema: { type: "object", additionalProperties: false, properties },
};

export async function runReadWarningSettingsTool(
  { input, store }: { input: unknown; store: RunawaySettingsStore },
): Promise<{ settings: RunawaySettings }> {
  if (input !== undefined && Object.keys(requireInputRecord({ input })).length > 0) {
    throw new ToolInputError({ message: `${readWarningSettingsTool.name} takes no arguments.` });
  }
  return { settings: await store.read() };
}

export async function runWarningSettingsTool(
  { input, store }: { input: unknown; store: RunawaySettingsStore },
): Promise<{ settings: RunawaySettings }> {
  const changes = input === undefined ? {} : requireInputRecord({ input });
  // A misspelled name must not read as a change that was made.
  const unknown = Object.keys(changes).filter(name => !Object.hasOwn(DEFAULT_RUNAWAY_SETTINGS, name));
  if (unknown.length > 0) throw new ToolInputError({ message: `Unknown setting: ${unknown.join(", ")}.` });
  if (Object.keys(changes).length === 0) {
    throw new ToolInputError({ message: `Name at least one setting to change. To see the limits, use ${readWarningSettingsTool.name}.` });
  }
  try {
    const settings = changedRunawaySettings(await store.read(), changes as Partial<RunawaySettings>);
    await store.save(changes as Partial<RunawaySettings>);
    return { settings };
  } catch (error) {
    if (error instanceof InvalidRunawaySetting) throw new ToolInputError({ message: error.message });
    throw error;
  }
}
