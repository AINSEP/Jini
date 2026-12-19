/** Runner-independent checks. Supply the runner's test/it function, as in search/testkit. */
import type { DomainModel } from '../contracts/model.js';
import { PROVIDER_ID_PATTERN, providerOk, type ProviderDefinition } from '../provider-registry.js';
import { checkMethods, type ProviderEntry } from './entry.js';
import { invokeProvider } from './invoke.js';

export interface ProviderEntryConformance<Port, Capability extends string> {
  /** A fresh definition per case. Use a working, disposable adapter. */
  readonly makeEntry: () => ProviderDefinition<ProviderEntry<Port, Capability>>;
  /** Construct one valid request for each declared capability. */
  readonly sampleRequest: (capability: Capability) => unknown;
}

type Registrar = (title: string, test: () => Promise<void>) => unknown;

export function runProviderEntryConformance<Port, Capability extends string>(
  describeFn: Registrar, { makeEntry, sampleRequest }: ProviderEntryConformance<Port, Capability>,
): void {
  type Definition = ReturnType<typeof makeEntry>;
  function check(title: string, run: (entry: Definition) => void | Promise<void>): void {
    describeFn(title, async () => {
      const entry = makeEntry();
      try { await run(entry); }
      finally { await entry.provider.dispose?.(); }
    });
  }

  check('uses a canonical provider id', ({ id }) => {
    if (typeof id !== 'string' || !PROVIDER_ID_PATTERN.test(id)) throw new Error('Invalid provider id');
  });

  check('memoizes concurrent and successful loads', async ({ provider }) => {
    const first = provider.load({});
    const concurrent = provider.load({});
    const [port, other] = await Promise.all([first, concurrent]);
    checkMethods(port, provider.port);
    if (first !== concurrent || port !== other || await provider.load({}) !== port) {
      throw new Error('Expected one shared load promise and one cached port');
    }
  });

  check('honors pre-abort without dispatching an operation', async entry => {
    const controller = new AbortController();
    controller.abort();
    const options = { signal: controller.signal };
    const loaded = await entry.provider.load(options).then(() => true, () => false);
    if (loaded) throw new Error('Aborted load succeeded');
    let called = false;
    const result = await invokeProvider(entry, 'abort', () => {
      called = true;
      return providerOk({ value: true });
    }, options);
    if (called || result.status !== 'rejected') throw new Error('Expected rejection before dispatch');
  });

  check('contains thrown operations without retry', async entry => {
    let calls = 0;
    const result = await invokeProvider(entry, 'throw', () => {
      calls++;
      throw new Error('conformance fault');
    });
    if (calls !== 1 || result.status !== 'unknown') throw new Error('Expected one indeterminate operation');
  });

  check('supports a sample request for every advertised capability', ({ provider }) => {
    const { capabilities } = provider;
    if (new Set(capabilities).size !== capabilities.length) throw new Error('Duplicate capability');
    for (const capability of capabilities) {
      const request = sampleRequest(capability);
      if (provider.supports && provider.supports(request) !== true) throw new Error(`Unsupported advertised capability: ${capability}`);
    }
  });
}

/** Supply a domain probe that renders and verifies the expected content. Filter keys
 * before copying values so even a getter for an adapter namespace stays untouched. */
export async function assertSharedRender<Model extends DomainModel>(
  model: Model, render: (shared: Omit<Model, 'native'>) => boolean | Promise<boolean>,
): Promise<void> {
  const shared = Object.fromEntries(Object.keys(model)
    .filter(key => key !== 'native')
    .map(key => [key, Reflect.get(model, key)])) as Omit<Model, 'native'>;
  if (await render(shared) !== true) throw new Error('Could not render from shared fields alone.');
}
