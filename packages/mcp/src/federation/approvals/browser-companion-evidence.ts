type Arguments = Readonly<Record<string, unknown>>;
type Step = { name: string; args: Arguments };

const BROWSER_ROUTING_TOOLS: ReadonlySet<string> = new Set(["list_connected_browsers", "select_browser", "switch_browser"]);
const READ_TOOLS: ReadonlySet<string> = new Set([
  "list_connected_browsers", "browser_list_tabs", "browser_chat_inbox", "browser_snapshot", "browser_extract",
  "browser_find", "browser_element", "browser_wait", "browser_verify", "browser_page_metrics",
  "browser_list_attachments", "browser_page_text", "browser_read_page",
]);
const READ_ACTIONS: ReadonlyMap<string, ReadonlySet<unknown>> = new Map([
  ["browser_artifact", new Set(["list", "read", "compare"])],
  ["browser_clipboard", new Set(["read"])],
  ["browser_console", new Set([undefined, "read", "logpoints"])],
  ["browser_diagnostics", new Set([undefined, "sample", "traceStatus"])],
  ["browser_dialog", new Set(["status"])],
  ["browser_emulate", new Set(["status"])],
  ["browser_handoff", new Set(["status"])],
  ["browser_network", new Set([undefined, "list", "get", "har", "routes"])],
  ["browser_settings", new Set(["get"])],
  ["browser_shortcuts", new Set(["list", "get", "record_status"])],
  ["browser_storage", new Set(["list", "get", "get_all"])],
  ["browser_tab", new Set(["list_popups"])],
  ["browser_webauthn", new Set(["list"])],
  ["browser_webmcp", new Set(["list"])],
]);
const DELETE_ACTIONS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["browser_storage", new Set(["delete", "clear"])],
  ["browser_shortcuts", new Set(["delete", "record_discard"])],
  ["browser_webauthn", new Set(["remove", "clear"])],
]);

const record = (value: unknown): Arguments =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Arguments : {};

export function isBrowserCompanionTool(serverName: string, toolName: string): boolean {
  // The CLI registration name and the published companion server name identify this protocol.
  return (serverName === "ainsep" || serverName === "ainsep-browser") &&
    (toolName.startsWith("browser_") || BROWSER_ROUTING_TOOLS.has(toolName));
}

function browserSteps(name: string, args: Arguments): Step[] {
  if (name !== "browser_batch" || !Array.isArray(args.steps)) return [{ name, args }];
  return args.steps.map(value => {
    const step = record(value);
    return { name: typeof step.name === "string" ? step.name : "", args: record(step.arguments) };
  });
}

function selectorLabels({ name, args }: Step): string[] {
  // Text being typed is content. Only a click or a submit gesture can activate its target.
  if (name !== "browser_click" && !(name === "browser_type" && args.enter === true)) return [];
  // A ref is an opaque element ID. Named selector IDs and attributes can carry intent.
  if (typeof args.selector !== "string") return [];
  const selector = args.selector.slice(0, 1000);
  const labels = [...selector.matchAll(/\[(?:aria-label|title|data-action|id)=["']([^"'\]]+)["']\]|#([\w-]+)/gi)];
  return labels.map(match => match[1] ?? match[2]!);
}

function stepHints(step: Step): string[] {
  const { name, args } = step;
  const hints = [name, ...selectorLabels(step)];
  if (typeof args.action_summary === "string") hints.push(args.action_summary.slice(0, 1000));
  // A storage clear deletes records. Closing a tab or pressing Delete in a text field does not.
  if (typeof args.action === "string" && DELETE_ACTIONS.get(name)?.has(args.action)) hints.push("delete");
  return hints;
}

function readStep({ name, args }: Step): boolean {
  return READ_TOOLS.has(name) || (args.clear !== true && READ_ACTIONS.get(name)?.has(args.action) === true);
}

/** Normalizes the companion's action evidence for the shared browser classifier. */
export function browserCompanionEvidence(toolName: string, args: Arguments) {
  const steps = browserSteps(toolName, args);
  return {
    readOnly: steps.length > 0 && steps.every(readStep),
    actionHints: steps.flatMap(stepHints),
  };
}
