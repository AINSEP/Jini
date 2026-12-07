type EntryRecord = Record<string, unknown>;
type RegistryRoot = { origin: string; prefix: string };
type FailureReason = 'invalid-registry' | 'invalid-lockfile' | 'missing-package' | 'unapproved-resolution';

export type PackageLockVerification = { ok: true } | { ok: false; reason: FailureReason };

const encodedSeparators = /%(?:2f|5c|25)/i;
const npmName = String.raw`(?:@[a-z\d][\w.-]*/)?[a-z\d][\w.-]*`;
const packageName = new RegExp(`^${npmName}$`, 'i');
const packagePath = new RegExp(`^node_modules/${npmName}(?:/node_modules/${npmName})*$`, 'i');

function isRecord(value: unknown): value is EntryRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unlinked(entry: unknown): entry is EntryRecord {
  return isRecord(entry) && (entry.link === undefined || entry.link === false);
}

function parseHttpUrl(value: string): URL | null {
  // Reject raw syntax the URL parser would silently strip or reinterpret.
  if (/[\s\\#\p{Cc}]/u.test(value)) return null;
  const authority = /^https?:\/\/([^/?#]+)/i.exec(value)?.[1];
  if (!authority || authority.includes('@')) return null;
  try { return new URL(value); }
  catch { return null; }
}

function registryRoot(value: string): RegistryRoot | null {
  const url = parseHttpUrl(value);
  if (!url || value.includes('?') || encodedSeparators.test(url.pathname)) return null;
  // A normalized allowlist must not silently become broader than the path the host supplied.
  if (/\/(?:\.|%2e){1,2}(?:\/|$)/i.test(value)) return null;
  const prefix = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`;
  return { origin: url.origin, prefix };
}

function registryRoots(values: readonly string[]): RegistryRoot[] | null {
  if (values.length === 0) return null;
  const roots: RegistryRoot[] = [];
  for (const value of values) {
    const root = registryRoot(value);
    if (!root) return null;
    roots.push(root);
  }
  return roots;
}

function approvedResolution(value: unknown, roots: readonly RegistryRoot[]): boolean {
  const url = typeof value === 'string' ? parseHttpUrl(value) : null;
  if (!url) return false;
  // Compare normalized URLs at directory boundaries. Scoped registries must not rely on
  // how a proxy or registry handles encoded (including multiply encoded) separators.
  return roots.some(({ origin, prefix }) => url.origin === origin && url.pathname.startsWith(prefix) &&
    url.pathname.length > prefix.length && (prefix === '/' || !encodedSeparators.test(url.pathname)));
}

function parseLock(text: string): { packages: EntryRecord; legacy: EntryRecord } | null {
  let input: unknown;
  try { input = JSON.parse(text); }
  catch { return null; }
  if (!isRecord(input) || !isRecord(input.packages) || !isRecord(input.packages[''])) return null;
  if (input.lockfileVersion !== 2 && input.lockfileVersion !== 3) return null;
  if (input.dependencies !== undefined && !isRecord(input.dependencies)) return null;
  return { packages: input.packages, legacy: input.dependencies ?? {} };
}

function verifiedModernEntry({ path, entry, packages, roots }: {
  path: string; entry: unknown; packages: EntryRecord; roots: readonly RegistryRoot[];
}): boolean {
  if (!unlinked(entry)) return false;
  if (path === '') return entry.resolved === undefined;
  if (!packagePath.test(path)) return false;
  if (entry.resolved !== undefined) return approvedResolution(entry.resolved, roots);
  const parentEnd = path.lastIndexOf('/node_modules/');
  // A real bundle is already inside its parent's tarball. Every ancestor is checked separately.
  return entry.inBundle === true && parentEnd > 0 && Object.hasOwn(packages, path.slice(0, parentEnd));
}

function verifiedLegacyResolution({ path, entry, packages, roots }: {
  path: string; entry: EntryRecord; packages: EntryRecord; roots: readonly RegistryRoot[];
}): boolean {
  if (entry.resolved !== undefined) return approvedResolution(entry.resolved, roots);
  // Older clients read this tree independently. Only a corroborated bundle may omit its URL.
  const modern = packages[path];
  return entry.bundled === true && isRecord(modern) && modern.inBundle === true && modern.resolved === undefined;
}

function verifiedLegacyTree({ legacy, packages, roots }: {
  legacy: EntryRecord; packages: EntryRecord; roots: readonly RegistryRoot[];
}): boolean {
  const pending = [{ parent: '', children: legacy }];
  while (pending.length) {
    const { parent, children } = pending.pop()!;
    const passed = Object.entries(children).every(([name, entry]) => {
      if (!packageName.test(name) || !unlinked(entry)) return false;
      const path = `${parent}node_modules/${name}`;
      if (!verifiedLegacyResolution({ path, entry, packages, roots })) return false;
      if (entry.dependencies === undefined) return true;
      if (!isRecord(entry.dependencies)) return false;
      pending.push({ parent: `${path}/`, children: entry.dependencies });
      return true;
    });
    if (!passed) return false;
  }
  return true;
}

/** Check npm lockfile v2/v3 publication sources without touching the filesystem or network. */
export function verifyPackageLock({ lockfileText, allowedRegistries }: {
  lockfileText: string; allowedRegistries: readonly string[];
}, { requiredPackages = [] }: { requiredPackages?: readonly string[] } = {}): PackageLockVerification {
  const roots = registryRoots(allowedRegistries);
  if (!roots) return { ok: false, reason: 'invalid-registry' };
  const lock = parseLock(lockfileText);
  if (!lock) return { ok: false, reason: 'invalid-lockfile' };
  const { packages, legacy } = lock;
  if (!requiredPackages.every((name) => packageName.test(name) && Object.hasOwn(packages, `node_modules/${name}`))) {
    return { ok: false, reason: 'missing-package' };
  }
  const modernPassed = Object.entries(packages).every(([path, entry]) => verifiedModernEntry({ path, entry, packages, roots }));
  if (!modernPassed || !verifiedLegacyTree({ legacy, packages, roots })) return { ok: false, reason: 'unapproved-resolution' };
  return { ok: true };
}
