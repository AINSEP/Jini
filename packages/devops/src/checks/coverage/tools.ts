type CatalogRow = { name: string; available: boolean };
type Capability = { surface: string; action: string; tools: readonly string[] };
type Exceptions = Readonly<Record<string, string>>;

function isCatalogRow(row: CatalogRow): boolean {
  return row !== null && typeof row === 'object'
    && typeof row.name === 'string' && row.name.trim().length > 0
    && typeof row.available === 'boolean';
}

function toolRoster(catalog: readonly CatalogRow[]) {
  if (!Array.isArray(catalog) || catalog.length === 0) throw new TypeError('Tool catalog must not be empty.');
  const names = new Set<string>();
  const executable = new Set<string>();
  for (const row of catalog) {
    if (!isCatalogRow(row)) throw new TypeError('Invalid tool catalog row.');
    if (names.has(row.name)) throw new TypeError('Duplicate tool catalog name.');
    names.add(row.name);
    if (row.available) executable.add(row.name);
  }
  if (executable.size === 0) throw new TypeError('Tool catalog must contain an executable tool.');
  return { executable, unavailable: [...names].filter(name => !executable.has(name)).sort() };
}

function exceptionFailures(
  { name, reason, base, missing }: { name: string; reason: string; base: Exceptions; missing: ReadonlySet<string> },
): string[] {
  const failures: string[] = [];
  if (typeof reason !== 'string' || !reason.trim()) failures.push('Exception needs a todo: ' + name);
  if (!Object.hasOwn(base, name)) failures.push('Allowlist grew: ' + name);
  if (!missing.has(name)) failures.push('Remove stale exception: ' + name);
  return failures;
}

/** Compare executable tools to passed assertions. The caller owns the exit policy for capability gaps. */
export function checkToolCoverage({ catalog, tested, allowlist, base, capabilities }: {
  catalog: readonly { name: string; available: boolean }[];
  tested: ReadonlySet<string>;
  allowlist: Readonly<Record<string, string>>;
  base: Readonly<Record<string, string>>;
  capabilities: readonly { surface: string; action: string; tools: readonly string[] }[];
}): {
  covered: string[];
  missing: string[];
  grandfathered: string[];
  unavailable: string[];
  gaps: { surface: string; action: string }[];
  failures: string[];
} {
  const { executable, unavailable } = toolRoster(catalog);
  const covered = [...executable].filter(name => tested.has(name)).sort();
  const missing = [...executable].filter(name => !tested.has(name)).sort();
  const missingNames = new Set(missing);
  const exceptions = new Map(Object.entries(allowlist));
  const gaps = capabilitiesWithoutTools(capabilities, executable);
  const failures = [
    ...[...tested].filter(name => !executable.has(name)).map(name => 'Evidence names a non-executable tool: ' + name),
    ...missing.filter(name => !exceptions.has(name)).map(name => 'Uncovered tool: ' + name),
    ...[...exceptions].flatMap(([name, reason]) => exceptionFailures({ name, reason, base, missing: missingNames })),
  ].sort();
  return { covered, missing, grandfathered: missing.filter(name => exceptions.has(name)), unavailable, gaps, failures };
}

function capabilitiesWithoutTools(capabilities: readonly Capability[], executable: ReadonlySet<string>) {
  return capabilities
    .filter(({ tools }) => !tools.some(name => executable.has(name)))
    .map(({ surface, action }) => ({ surface, action }));
}
