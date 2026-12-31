import { runEvalFlow, scenario, type EvalChatDriver, type EvalScenario } from "./scenario.js";

// Chromium revision 1255 in the workspace's Playwright 1.65.2.
const chromiumVersion = "159.0.8154.6";

interface Browser<Page> {
  version(): string;
  newPage(): Promise<Page>;
  close(): Promise<void>;
}

type Flow = Parameters<typeof runEvalFlow>[0];

/** Inject Playwright chromium and the host's page adapter. A nonpersistent launch
 * leaves the temporary profile and process lifetime with the browser driver. */
export async function runBrowserEval<Page>({
  chromium, host, id, toolAttempts, body, evidence, setTimeoutMs,
}: Pick<Flow, "body" | "evidence" | "setTimeoutMs"> & Pick<EvalScenario, "id" | "toolAttempts"> & {
  chromium: { launch(options: { args: string[] }): Promise<Browser<Page>> };
  host: { driver(page: Page): EvalChatDriver | Promise<EvalChatDriver> };
}, options: Parameters<typeof scenario>[1] = {}): Promise<void> {
  const browser = await chromium.launch({ args: ["--mute-audio"] });
  try {
    if (browser.version() !== chromiumVersion) throw new Error(`Evaluation requires Chromium ${chromiumVersion}.`);
    await runEvalFlow({
      setup: async () => {
        const chat = await host.driver(await browser.newPage());
        return scenario({ id, chat, toolAttempts }, options);
      },
      body, evidence, setTimeoutMs,
    });
  } finally {
    await browser.close();
  }
}
