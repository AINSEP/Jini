import type { HeadElement } from "./types.js";

export interface ContentTranslation {
  locale: string;
  itemId: string;
  status: "draft" | "published" | "outdated";
}

function canonical(tag: string): string {
  return Intl.getCanonicalLocales(tag)[0]!;
}

/** The default locale keeps the site's original URLs. Fallbacks never produce duplicate alternates. */
export function contentLocales({ primary, locales }: {
  primary: string;
  locales: readonly { tag: string; fallback?: string }[];
}) {
  const base = canonical(primary);
  const parents = new Map<string, string | undefined>();
  for (const { tag, fallback } of locales) {
    const key = canonical(tag);
    if (parents.has(key)) throw new Error("Duplicate content locale");
    parents.set(key, fallback === undefined ? undefined : canonical(fallback));
  }
  function chain(tag: string) {
    const seen = new Set<string>();
    let key: string | undefined = canonical(tag);
    while (key) {
      if (!parents.has(key)) throw new Error("Unknown content locale");
      if (seen.has(key)) throw new Error("Circular locale fallback");
      seen.add(key);
      key = parents.get(key);
    }
    return [...seen];
  }
  chain(base);
  for (const key of parents.keys()) chain(key);
  function localizedUrl({ locale, url }: { locale: string; url: string }) {
    const tag = chain(locale)[0]!;
    const target = new URL(url);
    if (!["http:", "https:"].includes(target.protocol)) throw new Error("Expected a web URL");
    if (tag !== base) target.pathname = "/" + tag + target.pathname;
    return target.href;
  }
  return {
    chain, localizedUrl,
    resolve({ locale, links }: { locale: string; links: readonly ContentTranslation[] }) {
      for (const key of chain(locale)) {
        const link = links.find(row => row.status === "published" && canonical(row.locale) === key);
        if (link) return link;
      }
      return undefined;
    },
    alternates(links: readonly (ContentTranslation & { url: string })[]): HeadElement[] {
      return links.filter(row => row.status === "published").map(row => ({
        kind: "link", rel: "alternate", priority: 120, hreflang: canonical(row.locale), href: localizedUrl(row),
      }));
    },
  };
}
