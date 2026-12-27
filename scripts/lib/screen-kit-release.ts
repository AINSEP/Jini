type ScreenKitManifest = Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;

/** The TypeScript manifest stores its data as a JSON literal so earlier versions can be read without executing them. */
export function parseScreenKitManifest(source: string | undefined): ScreenKitManifest {
  if (source === undefined) return {};
  const literal = /^export const screenKitRequirements = ([\s\S]+) as const;\s*$/.exec(source)?.[1];
  if (literal === undefined) throw new Error('Unexpected screen kit manifest format');
  return JSON.parse(literal) as ScreenKitManifest;
}

function memberPaths(sections: ScreenKitManifest[string]): string[] {
  return Object.entries(sections).flatMap(([section, names]) => names.map(name => `${section}.${name}`));
}

export function describeScreenKitChanges(before: ScreenKitManifest, after: ScreenKitManifest): string[] {
  return Object.entries(after).flatMap(([screen, sections]) => {
    const published = new Set(memberPaths(before[screen] ?? {}));
    return memberPaths(sections)
      .filter(path => !published.has(path))
      .map(path => `Host kit: ensure ${path} is supplied for ${screen}.`);
  });
}
