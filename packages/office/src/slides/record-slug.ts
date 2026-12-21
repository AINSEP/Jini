/** Normalize a record title to lowercase ASCII words, retaining numbers. */
export function recordSlugBase(title: string | null | undefined, type: string) {
  const normalized = title?.normalize('NFKD').replace(/\p{Mark}+/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '').slice(0, 120).replace(/-$/u, '');
  if (normalized && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(normalized)) return `record-${normalized}`;
  return normalized || `untitled-${type}`;
}

/** The caller checks both live slugs and aliases in the record's namespace. */
export function allocateRecordSlug(title: string | null | undefined, type: string, taken: (candidate: string) => boolean) {
  const base = recordSlugBase(title, type);
  for (let index = 1; ; index++) {
    const candidate = index === 1 ? base : `${base}-${index}`;
    if (!taken(candidate)) return candidate;
  }
}
