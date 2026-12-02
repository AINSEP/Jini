import { expect, it } from 'vitest';
import {
  FixedRootKeyKeyring, RootKeyFileAlreadyExistsError, UnusableRootKeyError,
  fingerprintRootKeyHex, parseRootKeyHex,
} from '../../keyring.env.js';
import { InMemoryKeyring } from '../../keyring.memory.js';
import { bindSiteKeyrings } from '../ordered-keyring.js';

it('BUG Q-JB05-17: preserves literal dollar text in site key refusal copy', async () => {
  class RefusingKeyring extends FixedRootKeyKeyring {
    override async derive(): Promise<never> {
      throw new UnusableRootKeyError({
        source: 'env', reason: 'too-short', message: 'The keyring refuses this material',
      });
    }
  }
  const unexpected = () => { throw new Error('unexpected key creation'); };
  const { EnvOrFileKeyring } = bindSiteKeyrings({
    defaultKeyId: 'v1', hkdfSalt: 'site',
    env: () => ({ KEY: '00'.repeat(32) }),
    readSourceMaterial: ({ source, env }) => source.kind === 'env' && env.KEY !== undefined ? { raw: env.KEY } : undefined,
    describeSource: ({ kind }) => kind,
    siteKeyFilePathFrom: () => undefined,
    FixedSiteKeyKeyring: RefusingKeyring, InMemoryKeyring,
    UnusableSiteKeyError: UnusableRootKeyError,
    SiteKeyFileAlreadyExistsError: RootKeyFileAlreadyExistsError,
    parseSiteKeyHex: parseRootKeyHex, fingerprintSiteKeyHex: fingerprintRootKeyHex,
    prepareDirectory: unexpected, generateFileSiteKey: unexpected,
    copy: {
      envVarName: 'KEY',
      rejectionDetail: { empty: () => 'empty', 'not-hex': () => 'not hex', 'odd-length': () => 'odd', 'too-short': () => 'short' },
      refusal: ({ subject, detail }) => `${subject}: ${detail}`,
      recoveryWarning: ({ source, reason }, _optional = {}) => source.kind !== 'env' ? 'Sealed using the file.' : reason === 'too-short' ? 'Sealed using the value.' : '',
      alreadyExists: ({ keyFilePath }) => `${keyFilePath} already exists`,
      rootRefusal: 'The keyring refuses', siteRefusal: 'Cash $& Carry refuses',
    },
  });
  const ring = new EnvOrFileKeyring({ sources: [{ kind: 'env' }] });

  await expect(ring.derive({ workspaceId: 'ws', purpose: 'vault', info: 'v1' })).rejects.toMatchObject({
    name: 'UnusableSiteKeyError',
    source: 'env',
    reason: 'too-short',
    message: 'Cash $& Carry refuses this material',
  });
});
