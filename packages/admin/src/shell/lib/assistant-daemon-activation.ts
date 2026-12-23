import { readAdminErrorBody } from "../../core/transport/error-body.js";

/** The slice of the host's frontend-session bridge this binding drives (structural, not a library import). */
export interface PageBindingBridge {
  rebind(required: { signal?: AbortSignal | undefined }, optional?: Record<string, never>): Promise<unknown>;
  bindToken(): string | null | undefined;
}

/** Host-bound activation callback shared by dock-open prewarm and first send. */
export type AssistantDaemonActivation = (
  requiredArgs: { signal?: AbortSignal | undefined }, optionalArgs?: Record<string, never>,
) => Promise<void>;

/** Dock-open pre-warm and first send share the authenticated API demand path.
 * Refusals throw the server's public reason so chat can show the cause and recovery action.
 * @param requiredArgs.endpoint The host's authenticated activation endpoint.
 */
export async function activateAssistantDaemon(
  { endpoint, signal }: { endpoint: string; signal?: AbortSignal | undefined }, { request = fetch }: { request?: typeof fetch } = {},
): Promise<void> {
  const deadline = AbortSignal.timeout(35_000);
  const response = await request(endpoint, {
    method: "POST", credentials: "same-origin", signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  }).catch((error: unknown) => {
    signal?.throwIfAborted();
    const detail = error instanceof Error ? error.name : 'No response from the page service.';
    throw new Error(`The assistant could not reach its page service. Retry your message; if it keeps failing, restart the site. Details: POST ${endpoint}; ${detail}`, { cause: error });
  });
  if (!response.ok) {
    // A non-JSON refusal still surfaces the HTTP status and recovery guidance below.
    const body: unknown = await response.json().catch((cause: unknown) => {
      if (cause instanceof SyntaxError) return undefined;
      throw new Error(`The assistant could not read its page service response (HTTP ${response.status}). Reload this admin page, then retry your message.`, { cause });
    });
    throw new Error(activationRefusalMessage({ status: response.status, body }));
  }
}

/** Format only the server's public refusal fields; empty/malformed payloads retain HTTP recovery guidance. */
function activationRefusalMessage({ status, body }: { status: number; body: unknown }, _optionalArgs = {}): string {
  const { message, code, detail, action, errorId } = readAdminErrorBody(body);
  const sentence = typeof message === "string" && message.trim() ? message
    : `The assistant service returned HTTP ${status}. Restart the site or the app.`;
  // The next step stays on the sentence's line, so a notice that headlines one line keeps both.
  const reason = [sentence, action].filter(Boolean).join(' ');
  const details = [code, detail, errorId].filter((value): value is string => typeof value === 'string' && value.length > 0);
  return details.length ? `${reason}\nDetails: HTTP ${status}; ${details.join('; ')}` : reason;
}

/** Wake through the authenticated API, then ensure a current page attachment.
 * @returns The current token, or undefined on surfaces with no page bridge.
 * @param options.onActivationSettled - Optional notification on activation success or failure,
 * before waiting for page attachment, so host startup feedback ends at the activation boundary.
 * @throws On activation failure, cancellation or a bridge that does not attach within 5s after ready.
 * @complexity O(1), one activation and one bounded attachment wait.
 */
export async function prepareAssistantPageBinding(
  { bridge, signal, activate }: { bridge?: PageBindingBridge | null | undefined; signal?: AbortSignal | undefined; activate: AssistantDaemonActivation },
  { onActivationSettled }: {
    onActivationSettled?: () => void;
  } = {},
): Promise<string | undefined> {
  try { await activate({ signal }, {}); }
  finally { onActivationSettled?.(); }
  signal?.throwIfAborted();
  if (!bridge) return undefined;
  const deadline = AbortSignal.timeout(5_000);
  const waitSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  waitSignal.throwIfAborted();
  await bridge.rebind({ signal: waitSignal }, {}).catch(cause => {
    signal?.throwIfAborted();
    throw new Error('The assistant could not attach to this page. Reload this admin page, then retry your message. Details: page attachment did not finish after service activation.', { cause });
  });
  signal?.throwIfAborted();
  const token = bridge.bindToken();
  if (!token) throw new Error("The assistant page is not attached. Reload this admin page, then retry your message. Details: no page binding token after attachment.");
  return token;
}
