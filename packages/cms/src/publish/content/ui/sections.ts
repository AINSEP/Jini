/**
 * @file The neutral mechanics of a publishable-section table: the {@link PublishSection} shape, a
 * builder that keeps `entityTypes` and the label maps in step, and the lookups over a table. The TABLE
 * itself — which entity types a host publishes and what they are called — is host policy and is
 * injected as `sections` into every lookup (K5); nothing here names a product's entity types.
 *
 * `labelKey`/`descriptionKey`/`typeLabelKeys` are English copy keys; the host resolves them through its
 * own dictionary. Pure data, no runtime dependency (see `index.ts`).
 */

import type { PublishSection } from "@jini-ai/core/contracts/site/ui-sections";
export type { PublishSection } from "@jini-ai/core/contracts/site/ui-sections";

/** @complexity O(sections). */
export function publishSectionById({ id, sections }: { id: string; sections: readonly PublishSection[] }, _optional = {}): PublishSection | undefined {
  return sections.find((candidate) => candidate.section === id);
}

/**
 * The section whose `entityTypes` is exactly this set (order-insensitive), or `undefined` — a
 * scope naming some other mix of types is not any one section's button.
 *
 * @complexity O(sections × types).
 */
export function publishSectionForEntityTypes({ entityTypes, sections }: { entityTypes: readonly string[]; sections: readonly PublishSection[] }, _optional: Record<string, never> = {}): PublishSection | undefined {
  const wanted = new Set(entityTypes);
  return sections.find(
    (candidate) =>
      candidate.entityTypes.length === wanted.size && candidate.entityTypes.every((type) => wanted.has(type)),
  );
}

/** The friendly type name for the dialog's type column, or the raw `entityType` for a type no
 *  section names yet (degraded, never blank). @complexity O(sections). */
export function publishEntityTypeLabel({ entityType, sections }: { entityType: string; sections: readonly PublishSection[] }, _optional = {}): string {
  return sectionTypeLabel({ entityType, sections, labelKey: "typeLabelKeys" });
}

/** The plural friendly name for a counted line, or the raw `entityType` for a type no section names
 *  yet (degraded, never blank). @complexity O(sections). */
export function publishEntityTypePluralLabel({ entityType, sections }: { entityType: string; sections: readonly PublishSection[] }, _optional = {}): string {
  return sectionTypeLabel({ entityType, sections, labelKey: "typePluralLabelKeys" });
}

/** Shared first-match lookup; missing labels keep the raw type name. */
function sectionTypeLabel({ entityType, sections, labelKey }: {
  entityType: string; sections: readonly PublishSection[]; labelKey: "typeLabelKeys" | "typePluralLabelKeys";
}, _optional = {}): string {
  for (const candidate of sections) {
    const label = candidate[labelKey][entityType];
    if (label !== undefined) return label;
  }
  return entityType;
}

/** Builds one section row, deriving `entityTypes` from the type-label keys so the three can never
 *  disagree. The host's table is made of these. */
export function definePublishSection<const S extends string, const T extends Record<string, string>>({ id, labelKey, descriptionKey, typeLabelKeys, typePluralLabelKeys }: { id: S; labelKey: string; descriptionKey: string; typeLabelKeys: T; typePluralLabelKeys: { readonly [K in keyof T]: string } }, _optional = {}): {
  section: S;
  entityTypes: readonly (keyof T & string)[];
  labelKey: string;
  descriptionKey: string;
  typeLabelKeys: T;
  typePluralLabelKeys: { readonly [K in keyof T]: string };
} {
  return {
    section: id,
    entityTypes: Object.keys(typeLabelKeys) as (keyof T & string)[],
    labelKey,
    descriptionKey,
    typeLabelKeys,
    typePluralLabelKeys,
  };
}
