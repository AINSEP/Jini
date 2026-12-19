import type { AdminNavGroup } from '../../core/manifest/rules.js';

export interface SidebarNavGroup extends AdminNavGroup {
  /** Stable id for a group whose headings are already localized by the host. */
  readonly id?: string;
}

export type SidebarGroupId = (group: AdminNavGroup, index: number) => string;
export type IdentifiedSidebarGroup = SidebarNavGroup & { readonly id: string };

export class SidebarGroupIdentityError extends Error {
  override readonly name = 'SidebarGroupIdentityError';
}

function defaultGroupId(group: AdminNavGroup, index: number): string {
  if (!group.label) return '@ungrouped:' + index;
  // Escape the reserved prefix without changing ordinary pre-translation manifest keys.
  return group.label.startsWith('@') ? '@' + group.label : group.label;
}

export function identifySidebarGroups({ groups }: { groups: readonly SidebarNavGroup[] },
  { getGroupId = defaultGroupId }: { getGroupId?: SidebarGroupId | undefined } = {},
): readonly IdentifiedSidebarGroup[] {
  const ids = new Set<string>();
  return groups.map((group, index) => {
    const id = group.id ?? getGroupId(group, index);
    if (id.trim() === '' || ids.has(id)) throw new SidebarGroupIdentityError('Sidebar group IDs must be non-empty and unique.');
    ids.add(id);
    return { ...group, id };
  });
}

type TranslateNav = (required: { readonly groups: readonly AdminNavGroup[] }) => readonly AdminNavGroup[];

function sourceId(group: AdminNavGroup, byItem: ReadonlyMap<string, string>): string {
  const owners = new Set(group.items.map(({ id }) => byItem.get(id)));
  const id = owners.values().next().value;
  if (owners.size !== 1 || id === undefined) throw new SidebarGroupIdentityError('Navigation translation must preserve sidebar groups.');
  return id;
}

export function translateIdentifiedSidebarGroups({ groups, translateNav }: {
  groups: readonly IdentifiedSidebarGroup[]; translateNav: TranslateNav;
}): readonly IdentifiedSidebarGroup[] {
  const byItem = new Map(groups.flatMap((group) => group.items.map(({ id }) => [id, group.id] as const)));
  // A translator can return fresh group objects or reorder them. Item IDs associate the labels
  // with the original groups without letting a translated heading become a persistence key.
  return translateNav({ groups }).map((group) => ({ ...group, id: sourceId(group, byItem) }));
}
