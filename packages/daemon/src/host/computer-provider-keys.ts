import { readFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import type { KeyringPort, SecretSealerPort, SealedSecret } from '@jini-ai/core/contracts/vault';
import type { SavedApiKey, ProviderSecret, ProviderKeyRecords as Records } from '@jini-ai/core/provider-keys';
import { providerKeyResult } from '@jini-ai/core/errors/catalog';

interface ComputerStorage {
  sealer(keyring: KeyringPort): SecretSealerPort;
  writeJsonFileAtomicAsync(input: { filePath: string; data: SealedSecret },
    options: { mode: number; refuseSymlink: true; verifyOwnerOnly: true }): Promise<void>;
  withFileLock(input: { lockPath: string; run(lock: { assertHeld(input: Record<string, never>): Promise<void> }): Promise<void> },
    options: { createParent: true }): Promise<void>;
}
type Choice = 'here' | 'everywhere' | 'cancel';
export interface ComputerProviderKeyOptions {
  local: Records;
  storage: ComputerStorage;
  enabled?: boolean;
  /** Trusted host composition, never request data or user settings. */
  host: { kind: 'desktop' | 'server'; singleUser: boolean; localOnly: boolean };
  appId: string;
  /** Resolve the same machine-local OS account key for this service across apps. */
  osKeyring(service: string): Promise<KeyringPort | undefined>;
  chooseRemoval(key: SavedApiKey): Promise<Choice>;
}

interface Permission {
  appId: string;
  uses: readonly string[];
  useOrder: Readonly<Record<string, number>>;
}
interface Entry {
  key: Omit<ProviderSecret, 'uses' | 'useOrder'>;
  permissions: Permission[];
}
const service = 'jini.provider-keys.v1';

function encryptedFile(filePath: string, keyring: KeyringPort, storage: ComputerStorage) {
  const { writeJsonFileAtomicAsync, withFileLock } = storage;
  const sealer = storage.sealer(keyring);
  async function decode(contents: string): Promise<Entry[]> {
    const sealed = JSON.parse(contents);
    const entries = JSON.parse(await sealer.open({ sealed }, { aad: service }));
    if (!Array.isArray(entries)) throw new Error('Invalid provider records');
    return entries;
  }
  async function read() {
    return decode(await readFile(filePath, 'utf8'));
  }
  async function write(entries: Entry[], assertHeld: () => Promise<void>) {
    const plaintext = JSON.stringify(entries);
    const sealed = await sealer.seal({ plaintext, aad: service, key: await keyring.activeKey({}) });
    if (await sealer.open({ sealed }, { aad: service }) !== plaintext) throw new Error('Unavailable');
    await assertHeld();
    await writeJsonFileAtomicAsync({ filePath, data: sealed },
      { mode: 0o600, refuseSymlink: true, verifyOwnerOnly: true });
  }
  function locked(run: (save: (rows: Entry[]) => Promise<void>) => Promise<void>) {
    return withFileLock({ lockPath: filePath + '.lock', run: lock => {
      const assertHeld = () => lock.assertHeld({});
      return run(rows => write(rows, assertHeld));
    } }, { createParent: true });
  }
  async function initialize() {
    await locked(async save => {
      let contents: string;
      try { contents = await readFile(filePath, 'utf8'); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        await save([]);
        return;
      }
      await decode(contents);
    });
  }
  return { read, locked, initialize };
}

function project(entries: Entry[], appId: string): ProviderSecret[] {
  return entries.map(({ key, permissions }) => {
    const own = permissions.find(item => item.appId === appId);
    return { ...key, shared: true, uses: own?.uses ?? [], useOrder: own?.useOrder ?? {} };
  });
}

function persist(entries: Entry[], rows: readonly ProviderSecret[], appId: string) {
  const previous = new Map(entries.map(entry => [entry.key.id, entry.permissions]));
  return rows.map(({ uses, useOrder = {}, ...key }) => {
    const permissions = (previous.get(key.id) ?? []).filter(item => item.appId !== appId);
    if (uses.length) permissions.push({ appId, uses, useOrder });
    return { key, permissions };
  });
}

function combine(local: readonly ProviderSecret[], shared: readonly ProviderSecret[]) {
  const rows = [...local, ...shared];
  if (new Set(rows.map(row => row.id)).size !== rows.length) throw new Error('Duplicate identity');
  return rows;
}

function computerRecords(file: ReturnType<typeof encryptedFile>, options: ComputerProviderKeyOptions) {
  const { local, appId, chooseRemoval } = options;
  return {
    chooseRemoval,
    async read() {
      return combine(await local.read(), project(await file.read(), appId));
    },
    async change(edit: Parameters<Records['change']>[0]) {
      await file.locked(async save => {
        const entries = await file.read();
        const shared = project(entries, appId);
        const existing = await local.read();
        const next = edit(combine(existing, shared));
        const previous = existing.find(row => !next.includes(row));
        if (previous) {
          const replacement = next.find(row => row.id === previous.id);
          await editLocal(local, previous, replacement);
          return;
        }
        await save(persist(entries, next.filter(row => !existing.includes(row)), appId));
      });
    },
  };
}

function editLocal(local: Records, previous: ProviderSecret, replacement?: ProviderSecret) {
  return local.change(rows => {
    const current = rows.find(row => row.id === previous.id);
    if (!current || current.value !== previous.value || current.uses.join() !== previous.uses.join()) {
      throw new Error('Changed');
    }
    return rows.flatMap(row => row === current ? replacement ?? [] : row);
  });
}

function supported({ kind, singleUser, localOnly }: ComputerProviderKeyOptions['host']) {
  return kind === 'desktop' && singleUser === true && localOnly === true;
}

/** The public host entry always resolves the operating system user's home. */
export async function openComputerProviderKeys(options: ComputerProviderKeyOptions, { home }: { home?: string } = {}) {
  const records = options.local;
  if (options.enabled !== true) return { records, status: 'app' as const };
  if (!supported(options.host)) return { records, status: 'unsupported' as const };
  const result = await providerKeyResult(async () => {
    const keyring = await options.osKeyring(service);
    if (!keyring || !options.appId.trim()) throw new Error('Unavailable');
    const file = encryptedFile(join(home ?? userInfo().homedir, '.jini', 'provider-keys.v1.sealed'), keyring, options.storage);
    await file.initialize();
    return { records: computerRecords(file, options), status: 'computer' as const };
  });
  return result.ok ? result.value : { records, status: 'unavailable' as const };
}

export function createComputerProviderKeyStore(options: ComputerProviderKeyOptions) {
  return openComputerProviderKeys(options);
}
