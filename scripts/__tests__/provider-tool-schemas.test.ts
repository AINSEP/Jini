import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { batchDescriptorFor } from '../../packages/core/src/batch-tool-inputs.js';
import { providerSafeToolSchema } from '../../packages/core/src/provider-tool-schema.js';

// Needs a workspace build: the definitions are read from each package's published output.
const FORBIDDEN = ['oneOf', 'anyOf', 'allOf', 'enum', 'const', 'not', '$ref'];
const PROTOCOLS = ['anthropic', 'openai', 'azure', 'google'] as const;
type Entry = [string, Record<string, unknown>];
let definitions: Entry[] = [];

const unsafeKeys = (schema: Record<string, unknown>) => [
  ...FORBIDDEN.filter(key => Object.hasOwn(schema, key)),
  ...(String(schema.type).toLowerCase() === 'object' ? [] : ['type']),
];

/** The batch wrapper adds its own root `allOf`, so every batchable tool is checked in that form too. */
function batched([id, schema]: Entry): Entry[] {
  try {
    const descriptor = batchDescriptorFor({ descriptor: { id, inputSchema: schema }, tool: {} as never });
    return [[`${id} (batch)`, descriptor.inputSchema as Record<string, unknown>]];
  } catch {
    return []; // Not batchable: no object properties, or an `items` field of its own.
  }
}

beforeAll(async () => {
  const script = fileURLToPath(new URL('../testing/discover-tool-schemas.mjs', import.meta.url));
  const output = execFileSync(process.execPath, [script], { encoding: 'utf8', timeout: 120_000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024 });
  const found = JSON.parse(output.trimEnd().split('\n').at(-1)!) as Entry[];
  definitions = [...found, ...found.flatMap(batched)];
}, 130_000);

describe('every built-in tool definition is safe to send to a provider', () => {
  it('finds the built-in tools, including the ones with a root union', () => {
    expect(definitions.length).toBeGreaterThan(600);
    const rooted = definitions.filter(([, schema]) => unsafeKeys(schema).length > 0).map(([id]) => id.split(':').at(-1));
    expect(rooted).toEqual(expect.arrayContaining(['describe_tool', 'content_post_preview', 'connect_connector', 'sheets_format']));
  });

  it.each(PROTOCOLS)('%s: converted schemas have an object root without union keywords', async protocol => {
    const { compileOperationSchema } = await import('../../packages/agent-runtime/src/providers/operation-schema.js');
    const failures = definitions.flatMap(([id, schema]) => [false, true].flatMap(strict => {
      const keys = unsafeKeys(compileOperationSchema({ schema, protocol }, { strict }).schema);
      return keys.length > 0 ? [`${id} strict=${strict}: ${keys.join(',')}`] : [];
    }));
    expect(failures).toEqual([]);
  });

  it('keeps every root field of every definition', () => {
    const lost = definitions.flatMap(([id, schema]) => {
      const kept = providerSafeToolSchema({ schema }).schema.properties as Record<string, unknown> | undefined;
      return Object.keys((schema.properties ?? {}) as object).filter(name => !Object.hasOwn(kept ?? {}, name)).map(name => `${id}.${name}`);
    });
    expect(lost).toEqual([]);
  });
});
