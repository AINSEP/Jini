import { basename, win32 } from 'node:path';
import { FsFilePathError, isGuardedFileNameDenied,
  type DenyRules, type GuardedFileReader, type GuardedReaderLimits,
} from '@jini-ai/core/filesystem';
import {
  type FileAttachment, type FileOperationOptions, type FileReadLimits, type FileReadRefusal,
} from './contracts.js';

const builtInDenyRules: DenyRules = {
  segments: new Set(['secrets', '.git', '.ssh', '.aws', '.gnupg', '.hostvault']),
  filenamePatterns: [
    /^\.env(?:\..*)?$/i, /\.(?:db|sqlite3?|pem|key|crt|cer|p12|pfx|keystore)(?:-(?:wal|shm|journal))?$/i,
    /^\.(?:npmrc|netrc|git-credentials|credentials\.json)$/i, /^credentials(?:\.json)?$/i,
    /^id_(?:rsa|dsa|ecdsa|ed25519).*(?<!\.pub)$/i, /^client_secret.*\.json$/i,
  ],
};

export function combineDenyRules(rules?: DenyRules): DenyRules {
  return {
    segments: new Set([...builtInDenyRules.segments, ...(rules?.segments ?? [])]),
    filenamePatterns: [...builtInDenyRules.filenamePatterns, ...(rules?.filenamePatterns ?? [])],
  };
}

type GuardedRootInput = { rootPath: string; denyRules: DenyRules; limits: GuardedReaderLimits };
type DescriptorOptions = { descriptorRead?: { rejectGrowth?: boolean } };

/** Bind the platform guarded reader (and its native filesystem) at host composition. */
export type OpenGuardedRoot = (required: GuardedRootInput, optional?: DescriptorOptions) => Pick<GuardedFileReader, 'read' | 'readBytes'>;

export interface GuardedTextHost {
  readonly denyRules: DenyRules;
  readonly limits: GuardedReaderLimits;
  readonly openGuardedRoot: OpenGuardedRoot;
}

type ResolvedPath = { rootPath: string; relativePath: string };
type RawText = { content: string; bytes: number };
type LegacyGuard = { readonly readFsFile: (request: ResolvedPath) => RawText };

/** Compatibility path for existing raw-text tools. This intentionally does not parse CSV,
 * redact inline content or paginate. The host retains the old guard and refusal contract. */
export function readGuardedText(request: ResolvedPath, { guard }: { guard: GuardedTextHost | LegacyGuard }): RawText {
  if ('readFsFile' in guard) return guard.readFsFile(request);
  const { openGuardedRoot, denyRules, limits } = guard;
  return openGuardedRoot({ rootPath: request.rootPath, denyRules, limits }).read({ relativePath: request.relativePath });
}

export async function readRootFile(
  { rootPath, relativePath, denyRules, limits, openGuardedRoot }: ResolvedPath & {
    denyRules: DenyRules; limits: FileReadLimits; openGuardedRoot: OpenGuardedRoot;
  }, optional: FileOperationOptions = {},
): Promise<FileAttachment> {
  const guard = openGuardedRoot({ rootPath, denyRules,
    limits: { maxFileBytes: limits.maxInputBytes, binarySniffBytes: 4096, maxListedFiles: 100, maxWalkDepth: 12, maxWalkEntries: 1000 } },
  { descriptorRead: { rejectGrowth: true } });
  const bytes = await guard.readBytes({ relativePath, maxBytes: limits.maxInputBytes });
  optional.signal?.throwIfAborted();
  return { bytes, name: basename(relativePath) };
}

/** The attachment name is not a path. Refuse path-like input rather than resolving it anywhere. */
export function checkAttachmentName({ name, denyRules }: { name: string; denyRules: DenyRules }): FileReadRefusal | undefined {
  if (!name || name === '.' || name === '..' || name.includes('\0') || name !== win32.basename(basename(name))) {
    return { ok: false, code: 'denied', message: 'The attachment must have a filename without a drive or directory path.' };
  }
  if (isGuardedFileNameDenied({ fileName: name, denyRules })) {
    return { ok: false, code: 'denied', message: 'Reading this kind of sensitive filename is not allowed.' };
  }
  return undefined;
}

export function guardedRefusal(error: unknown): FileReadRefusal {
  if (error instanceof FsFilePathError && error.code === 'outside_root') {
    return { ok: false, code: 'outside_root', message: 'Choose a file inside one of the roots allowed for this tool.' };
  }
  if (error instanceof FsFilePathError && error.code === 'too_large') {
    return { ok: false, code: 'too_large', message: 'The file exceeds the input byte limit. Choose a smaller file.' };
  }
  return { ok: false, code: 'denied', message: 'This path is missing, is blocked by the file policy, or is not a readable regular file.' };
}
