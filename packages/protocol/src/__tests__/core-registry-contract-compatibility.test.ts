import { expect, expectTypeOf, it } from 'vitest';
import type { z } from 'zod/v3';
import * as core from '@jini-ai/core/contracts/registry';
import * as protocol from '../index.js';

it('keeps every registry schema output equal to its core contract and legacy export', () => {
  expectTypeOf<z.infer<typeof protocol.RegistryBackendKindSchema>>().toEqualTypeOf<core.RegistryBackendKind>();
  expectTypeOf<protocol.RegistryBackendKind>().toEqualTypeOf<core.RegistryBackendKind>();
  expectTypeOf<z.infer<typeof protocol.RegistryTrustSchema>>().toEqualTypeOf<core.RegistryTrust>();
  expectTypeOf<protocol.RegistryTrust>().toEqualTypeOf<core.RegistryTrust>();
  expectTypeOf<z.infer<typeof protocol.RegistryDistSchema>>().toEqualTypeOf<core.RegistryDist>();
  expectTypeOf<protocol.RegistryDist>().toEqualTypeOf<core.RegistryDist>();
  expectTypeOf<z.infer<typeof protocol.RegistryPublisherSchema>>().toEqualTypeOf<core.RegistryPublisher>();
  expectTypeOf<protocol.RegistryPublisher>().toEqualTypeOf<core.RegistryPublisher>();
  expectTypeOf<z.infer<typeof protocol.RegistryMetricsSchema>>().toEqualTypeOf<core.RegistryMetrics>();
  expectTypeOf<protocol.RegistryMetrics>().toEqualTypeOf<core.RegistryMetrics>();
  expectTypeOf<z.infer<typeof protocol.RegistrySignatureSchema>>().toEqualTypeOf<core.RegistrySignature>();
  expectTypeOf<protocol.RegistrySignature>().toEqualTypeOf<core.RegistrySignature>();
  expectTypeOf<z.infer<typeof protocol.RegistryVersionSchema>>().toEqualTypeOf<core.RegistryVersion>();
  expectTypeOf<protocol.RegistryVersion>().toEqualTypeOf<core.RegistryVersion>();
  expectTypeOf<z.infer<typeof protocol.RegistryEntrySchema>>().toEqualTypeOf<core.RegistryEntry>();
  expectTypeOf<protocol.RegistryEntry>().toEqualTypeOf<core.RegistryEntry>();
  expectTypeOf<z.infer<typeof protocol.RegistryManifestSchema>>().toEqualTypeOf<core.RegistryManifest>();
  expectTypeOf<protocol.RegistryManifest>().toEqualTypeOf<core.RegistryManifest>();
  expectTypeOf<z.infer<typeof protocol.RegistryListFilterSchema>>().toEqualTypeOf<core.RegistryListFilter>();
  expectTypeOf<protocol.RegistryListFilter>().toEqualTypeOf<core.RegistryListFilter>();
  expectTypeOf<z.infer<typeof protocol.RegistrySearchQuerySchema>>().toEqualTypeOf<core.RegistrySearchQuery>();
  expectTypeOf<protocol.RegistrySearchQuery>().toEqualTypeOf<core.RegistrySearchQuery>();
  expectTypeOf<z.infer<typeof protocol.RegistrySearchResultSchema>>().toEqualTypeOf<core.RegistrySearchResult>();
  expectTypeOf<protocol.RegistrySearchResult>().toEqualTypeOf<core.RegistrySearchResult>();
  expectTypeOf<z.infer<typeof protocol.ResolvedRegistryEntrySchema>>().toEqualTypeOf<core.ResolvedRegistryEntry>();
  expectTypeOf<protocol.ResolvedRegistryEntry>().toEqualTypeOf<core.ResolvedRegistryEntry>();
  expectTypeOf<z.infer<typeof protocol.RegistryPublishRequestSchema>>().toEqualTypeOf<core.RegistryPublishRequest>();
  expectTypeOf<protocol.RegistryPublishRequest>().toEqualTypeOf<core.RegistryPublishRequest>();
  expectTypeOf<z.infer<typeof protocol.RegistryPublishOutcomeSchema>>().toEqualTypeOf<core.RegistryPublishOutcome>();
  expectTypeOf<protocol.RegistryPublishOutcome>().toEqualTypeOf<core.RegistryPublishOutcome>();
  expectTypeOf<z.infer<typeof protocol.RegistryDoctorIssueSchema>>().toEqualTypeOf<core.RegistryDoctorIssue>();
  expectTypeOf<protocol.RegistryDoctorIssue>().toEqualTypeOf<core.RegistryDoctorIssue>();
  expectTypeOf<z.infer<typeof protocol.RegistryDoctorReportSchema>>().toEqualTypeOf<core.RegistryDoctorReport>();
  expectTypeOf<protocol.RegistryDoctorReport>().toEqualTypeOf<core.RegistryDoctorReport>();
  expectTypeOf<z.infer<typeof protocol.RegistryYankOutcomeSchema>>().toEqualTypeOf<core.RegistryYankOutcome>();
  expectTypeOf<protocol.RegistryYankOutcome>().toEqualTypeOf<core.RegistryYankOutcome>();
  expect(Object.keys(core)).toEqual([]);
});

it('preserves optional backend operations and generic factory configuration', () => {
  expectTypeOf<core.RegistryBackend>().toEqualTypeOf<protocol.RegistryBackend>();
  expectTypeOf<core.RegistryBackendFactory<{ path: string }>>()
    .toEqualTypeOf<protocol.RegistryBackendFactory<{ path: string }>>();
  expect(protocol.RegistryBackendKindSchema.options).toEqual(['github', 'http', 'local', 'db']);
  expect(protocol.RegistryTrustSchema.options).toEqual(['official', 'trusted', 'restricted']);
});

it('preserves registry defaults and nested extension fields at the protocol validation boundary', () => {
  const entry: core.RegistryEntry = protocol.RegistryEntrySchema.parse({
    name: 'vendor/example', version: '1.0.0', source: 'local:example', extension: { enabled: true },
    dist: { archive: 'example.tgz', extension: 'distribution' },
    versions: [{ version: '1.0.0', extension: 'version' }],
  });
  expect(entry).toEqual({
    name: 'vendor/example', version: '1.0.0', source: 'local:example', extension: { enabled: true },
    dist: { archive: 'example.tgz', extension: 'distribution' },
    versions: [{ version: '1.0.0', extension: 'version' }],
  });
  const resolved: core.ResolvedRegistryEntry = protocol.ResolvedRegistryEntrySchema.parse({
    backendId: 'local', backendKind: 'local', trust: 'official', entry,
    version: { version: '1.0.0' }, source: entry.source,
  });
  expect(resolved).toEqual({ backendId: 'local', backendKind: 'local', trust: 'official', entry,
    version: { version: '1.0.0' }, source: entry.source, verified: false });
  const query: core.RegistrySearchQuery = protocol.RegistrySearchQuerySchema.parse({});
  const publish: core.RegistryPublishOutcome = protocol.RegistryPublishOutcomeSchema.parse({ ok: true });
  const yank: core.RegistryYankOutcome = protocol.RegistryYankOutcomeSchema.parse({
    ok: true, name: entry.name, version: entry.version, reason: 'security',
  });
  expect(query).toEqual({ query: '' });
  expect(publish).toEqual({ ok: true, changedFiles: [], warnings: [] });
  expect(yank).toEqual({ ok: true, name: entry.name, version: entry.version, reason: 'security', warnings: [] });
});

it('still rejects unverified signer identities after the registry contract relocation', () => {
  const parsed = protocol.ResolvedRegistryEntrySchema.safeParse({
    backendId: 'local', backendKind: 'local', trust: 'official', source: 'local:example',
    entry: { name: 'vendor/example', version: '1.0.0', source: 'local:example' },
    version: { version: '1.0.0' }, verifiedIssuer: 'claimed-issuer', verifiedSubject: 'claimed-signer',
  });
  expect(parsed.success).toBe(false);
  expect(parsed.error?.issues.map(({ path, message }) => ({ path, message }))).toEqual([
    { path: ['verifiedIssuer'], message: 'Verification metadata requires verified: true' },
    { path: ['verifiedSubject'], message: 'Verification metadata requires verified: true' },
  ]);
});
