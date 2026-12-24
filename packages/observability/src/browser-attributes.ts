import { createConsoleLogger } from '@jini-ai/core/primitives';
import { admitTelemetryAttributes, createTelemetryAttributeDiagnostic, telemetryAliasScope, type OperationAttributes } from '@jini-ai/core/contracts/observability';
import { redactSecrets } from '@jini-ai/core/redaction';
import type { BrowserObservabilityEvent } from './browser.js';
import { redactLabel } from './otel.js';

const attributeLogger = createConsoleLogger({ prefix: '[observability]' });

const MAX_PENDING = 256;
const MAX_FIELDS = 64;

function attributesOf(event: BrowserObservabilityEvent): readonly (OperationAttributes | undefined)[] {
  switch (event.type) {
    case 'operation': return [event.input.attributes, event.outcome.attributes];
    case 'finished': return [event.input.attributes];
    case 'error': return [event.context.attributes];
    case 'metric': return [event.options.attributes];
    default: return [];
  }
}

/** Web Crypto may be unavailable on an insecure page. Omit the id in that case. */
function aliasWith(app: string) {
  const crypto = globalThis.crypto?.subtle;
  const encoder = new TextEncoder();
  let key: Promise<CryptoKey> | undefined;
  let pending = 0;
  return (text: string): Promise<string | undefined> | undefined => {
    if (crypto === undefined || pending >= MAX_PENDING) return undefined;
    key ??= crypto.digest('SHA-256', encoder.encode(telemetryAliasScope(app)))
      .then(bytes => crypto.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']));
    pending++;
    return key.then(async imported => {
      const signature = await crypto.sign('HMAC', imported, encoder.encode(text));
      const encoded = btoa(String.fromCharCode(...new Uint8Array(signature))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
      return '~' + encoded;
    }).catch(() => undefined).finally(() => { pending--; });
  };
}

export function browserAttributes(app: string) {
  const alias = aliasWith(app);
  const onDrop = createTelemetryAttributeDiagnostic(globalThis, name => attributeLogger.warn({ message: 'Dropped an attribute.' }, { meta: { name } }));
  const awaiting = new WeakMap<OperationAttributes, Promise<void>>();
  return {
    admit(attributes: OperationAttributes = {}, exactSecrets: readonly string[] = []): OperationAttributes {
      const admitted = admitTelemetryAttributes(attributes, {
        alias, onDrop, mask: input => redactLabel({ text: redactSecrets({ input }, { exactSecrets }) }),
      });
      const safe: Record<string, string | number> = Object.create(null);
      const pending: Promise<void>[] = [];
      for (const [name, value] of Object.entries(admitted).slice(0, MAX_FIELDS)) {
        if (typeof value === 'object') pending.push(value.then(id => {
          if (id === undefined) onDrop(name);
          else safe[name] = id;
        }));
        else safe[name] = value;
      }
      if (pending.length > 0) awaiting.set(safe, Promise.all(pending).then(() => {}));
      return safe;
    },
    ready(event: BrowserObservabilityEvent): Promise<void> | undefined {
      const tasks = attributesOf(event).flatMap(attrs => {
        const wait = attrs === undefined ? undefined : awaiting.get(attrs);
        return wait === undefined ? [] : [wait];
      });
      return tasks.length === 0 ? undefined : Promise.all(tasks).then(() => {});
    },
  };
}
