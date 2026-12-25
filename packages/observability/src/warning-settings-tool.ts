/** @file The tool that shows and changes the warning limits. The app keeps them; this never does. */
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
  interruptAfterMinutes: number("How long one cause holds before it interrupts."),
};

export const warningSettingsTool: AgentToolDefinition = {
  name: "observability_change_warning_settings",
  purpose: "Show or change the limits for warnings about work that does not stop.",
  description: `Changes when this app warns about repeating calls, a busy processor, freezes or growing memory.
Use when: The user asks what the warning limits are, says the app warns too often or too late, or says that some repeated work is meant to run.
Don't use when: You want to see the warnings themselves (use observability_read_warnings). This does not stop any work.
Arguments: All fields are optional; only those given change. ${Object.keys(properties).join(", ")}. expected replaces the whole list, so read it first and pass it with the added name. No arguments changes nothing.
Returns: { settings }, the limits now in force.
Side effects: Saves the changed limits in the app and applies them at once. It sends nothing outside.
Fails when: A field is unknown or a value is out of range, so nothing changes, or the app keeps no warning settings (ToolInputError), or the caller lacks system.write permission (OBSERVABILITY_FORBIDDEN).
Keywords: warning limits, threshold, sensitivity. Example requests: "stop warning me about the health check", "warn me sooner about memory"`,
  sideEffects: "mutates-durable-state", authorization: { permission: "system.write" },
  inputSchema: { type: "object", additionalProperties: false, properties },
};

export async function runWarningSettingsTool(
  { input, store }: { input: unknown; store: RunawaySettingsStore | undefined },
): Promise<{ settings: RunawaySettings }> {
  const changes = input === undefined ? {} : requireInputRecord({ input });
  // A misspelled name must not read as a change that was made.
  const unknown = Object.keys(changes).filter(name => !Object.hasOwn(DEFAULT_RUNAWAY_SETTINGS, name));
  if (unknown.length > 0) throw new ToolInputError({ message: `Unknown setting: ${unknown.join(", ")}.` });
  if (store === undefined) throw new ToolInputError({ message: "Warning settings are not available in this app." });
  try {
    const settings = changedRunawaySettings(await store.read(), changes as Partial<RunawaySettings>);
    if (Object.keys(changes).length > 0) await store.save(changes as Partial<RunawaySettings>);
    return { settings };
  } catch (error) {
    if (error instanceof InvalidRunawaySetting) throw new ToolInputError({ message: error.message });
    throw error;
  }
}
