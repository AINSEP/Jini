import { lstatSync, mkdirSync, readdirSync, type Stats } from 'node:fs';
import { join } from 'node:path';
import { checkDoorPermissions, doorRegistryFile } from '@jini-ai/core/contracts/runtime';
import { createGuardedFileReader, createNodeAtomicFilesystem, createNodeGuardedReaderFilesystem, writeFileAtomic } from '@jini-ai/platform/fs';
import { createWindowsGuardedReaderFilesystem } from '@jini-ai/platform/fs/guarded-reader/windows';
import { z } from 'zod';

const identity = z.object({
  id: z.string().min(1), name: z.string().min(1), icon: z.string(), open: z.string().min(1),
});
const schema = identity.extend({ port: z.int().min(1).max(65535).nullable(), instance: z.uuid() }).strict();
export type AppIdentity = z.infer<typeof identity>;
export type AppRecord = z.infer<typeof schema>;
export type RecordIssue = { file: string; reason: 'linked' | 'foreign-owner' | 'permissions' | 'damaged' };
const maxFileBytes = 16384;

class Refusal extends Error {
  constructor(readonly reason: RecordIssue['reason']) { super(reason); }
}

function check(info: Stats, directory = false) {
  const uid = process.getuid?.();
  if (info.isSymbolicLink() || (!directory && info.nlink !== 1)) throw new Refusal('linked');
  if (uid !== undefined && uid !== info.uid) throw new Refusal('foreign-owner');
  try { checkDoorPermissions(info, directory, uid); }
  catch { throw new Refusal('permissions'); }
}

function reader(rootPath: string) {
  const windows = process.platform === 'win32';
  const fs = windows ? createWindowsGuardedReaderFilesystem({}) : createNodeGuardedReaderFilesystem({});
  return createGuardedFileReader({
    rootPath, denyRules: { segments: new Set(), filenamePatterns: [] },
    limits: { maxFileBytes, binarySniffBytes: 128, maxListedFiles: 1, maxWalkDepth: 1, maxWalkEntries: 1 },
    filesystem: { ...fs, openSync(path, flags, mode) {
      const fd = fs.openSync(path, flags, mode);
      try {
        check(fs.fstatSync!(fd));
        return fd;
      } catch (error) {
        fs.closeSync(fd);
        throw error;
      }
    } },
  }, { descriptorRead: windows ? { rejectGrowth: true } : { exactMode: 0o600, rejectGrowth: true } });
}

export function registry(directory: string, app: AppIdentity, report: (issue: RecordIssue) => void) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const verify = () => check(lstatSync(directory), true);
  verify();
  const files = reader(directory);
  const self = identity.parse(app);
  const filePath = join(directory, doorRegistryFile({ appId: self.id }));

  function read(file: string): AppRecord | undefined {
    verify();
    try {
      check(lstatSync(join(directory, file)));
      const record = schema.parse(JSON.parse(files.read({ relativePath: file }).content));
      if (doorRegistryFile({ appId: record.id }) !== file) throw new Refusal('damaged');
      return record;
    } catch (error) {
      report({ file, reason: error instanceof Refusal ? error.reason : 'damaged' });
      return undefined;
    }
  }

  function publish(port: number | null, instance: string) {
    verify();
    const previous = lstatSync(filePath, { throwIfNoEntry: false });
    if (previous) check(previous);
    const content = JSON.stringify(schema.parse({ ...self, port, instance }));
    if (Buffer.byteLength(content) > maxFileBytes) throw new Error('App record too large');
    writeFileAtomic({ filePath, content, fs: createNodeAtomicFilesystem({}) },
      { mode: 0o600, refuseSymlink: true, verifyOwnerOnly: true });
  }

  const get = (appId: string) => read(doorRegistryFile({ appId }));
  return {
    get, publish,
    close(instance: string) {
      if (get(self.id)?.instance === instance) publish(null, instance);
    },
    list() {
      verify();
      return readdirSync(directory).filter(file => file.endsWith('.json'))
        .map(read).filter((row): row is AppRecord => !!row && row.id !== self.id);
    },
  };
}

export type Registry = ReturnType<typeof registry>;
