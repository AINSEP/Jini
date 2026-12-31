const fixtureLegacyIdentity = { namespace: "oldhost", warning: 'Legacy extensions.oldhost agent-plugin metadata is deprecated; compatibility is retained through at least 2027-05-06. Portable packages use extensions.jini and unprefixed MCP metadata.' };
import { describe, expect, test } from 'vitest';
import { parseAgentPluginManifest } from '../../manifest.js';
import { validatePluginManifest } from '../../../manifest.js';

/**
 * @file Host-key policy (README "Extension namespaces"): one `extensions` entry per host, each
 * host reads only its own key. Callers without a namespace use `jini`, with a legacy-key fallback.
 */

const dualKey = {
  $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
  name: 'stock',
  extensions: {
    oldhost: { id: 'oldhost/stock', provides: ['stock-data'] },
    'other-host': { id: 'jini/stock', provides: ['market-data'] },
  },
};

function parsedIdentity(identityNamespace?: string) {
  const result = parseAgentPluginManifest({ value: dualKey }, { ...(identityNamespace === undefined ? {} : { identityNamespace }), legacyIdentity: fixtureLegacyIdentity });
  if (!result.ok) throw new Error(result.errors.join(' '));
  return { id: result.manifest.id, provides: result.manifest.provides };
}

describe('extension namespace per host', () => {
  test('each host reads only its own key from a dual-key manifest', () => {
    expect(parsedIdentity('oldhost')).toEqual({ id: 'oldhost/stock', provides: ['stock-data'] });
    expect(parsedIdentity('other-host')).toEqual({ id: 'jini/stock', provides: ['market-data'] });
  });

  test('a host with no key of its own gets the legacy identity, never another host\'s id', () => {
    expect(parsedIdentity('another-host')).toEqual({ id: 'unknown/stock', provides: [] });
  });

  test('omitting the namespace falls back to the legacy key when jini is absent', () => {
    expect(parsedIdentity()).toEqual(parsedIdentity('oldhost'));
  });

  test('an explicit oldhost request reads a declared canonical jini copy, without the legacy warning', () => {
    const value = { ...dualKey, extensions: { oldhost: dualKey.extensions.oldhost, jini: { id: 'jini/stock', provides: ['market-data'] } } };
    const result = parseAgentPluginManifest({ value }, { legacyIdentity: fixtureLegacyIdentity, identityNamespace: 'oldhost' });
    expect(result.ok && { id: result.manifest.id, warnings: result.warnings }).toEqual({ id: 'jini/stock', warnings: [] });
  });

  test('the object validator checks only the requested host key', () => {
    const foreignInvalid = { ...dualKey, extensions: { ...dualKey.extensions, 'other-host': { id: 'not a publisher id' } } };
    expect(validatePluginManifest({ value: foreignInvalid }, { legacyIdentity: fixtureLegacyIdentity, identityNamespace: 'other-host' })).toBe(false);
    expect(validatePluginManifest({ value: foreignInvalid }, { legacyIdentity: fixtureLegacyIdentity, identityNamespace: 'oldhost' })).toBe(true);
    expect(validatePluginManifest({ value: foreignInvalid }, { legacyIdentity: fixtureLegacyIdentity })).toBe(true);
  });
});
