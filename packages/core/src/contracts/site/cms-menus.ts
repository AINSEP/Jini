/**
 * @file Shared navigation targets, attributes and admin menu wire DTOs.
 * CMS owns stored readonly trees, validation and serialization. The editor may bind the wire tree's
 * target generic to its wider draft shape; route and projection tests still check the boundary.
 */

import type { JsonObject } from '../../primitives/json.js';

/** Default max menu nesting depth (root = depth 1). The CMS write check and the admin editor's move
 *  check read this one value; a host that changes the server's limit passes the same to the editor. */
export const ADMIN_MENU_DEFAULT_MAX_DEPTH = 5;

/** A link to a content entry (navigation's `NavEntryTarget`). */
export interface AdminMenuEntryTargetDto {
  readonly kind: 'entryRef';
  readonly entryType?: string;
  readonly lastKnownHref?: string;
  readonly entryId: string;
}

/** A link to a taxonomy term (navigation's `NavTermTarget`). */
export interface AdminMenuTermTargetDto {
  readonly kind: 'termRef';
  readonly termId: string;
  readonly taxonomy: string;
}

/** An absolute or site-relative URL (navigation's `NavUrlTarget`). */
export interface AdminMenuUrlTargetDto {
  readonly kind: 'url';
  readonly href: string;
}

/** A named core route (navigation's `NavRouteTarget`) with its optional static params. */
export interface AdminMenuRouteTargetDto {
  readonly kind: 'route';
  readonly route: string;
  readonly params?: JsonObject | undefined;
}

/** Wire-format link target, as stored and answered — structurally identical to navigation's `NavTarget`. */
export type AdminMenuTargetDto = AdminMenuEntryTargetDto | AdminMenuTermTargetDto | AdminMenuUrlTargetDto | AdminMenuRouteTargetDto;

/** Presentational item attributes (navigation's `NavItemAttrs`), passed through uninterpreted. */
export interface AdminMenuAttrsDto {
  readonly openInNewTab?: boolean | undefined;
  readonly rel?: string | undefined;
  readonly cssClass?: string | undefined;
  readonly description?: string | undefined;
  readonly icon?: string | undefined;
}

/** `"items"` renders the item tree; `"html"` renders the author's own markup. */
export type AdminMenuMode = 'items' | 'html';

/** A menu's lifecycle state as answered. */
export type AdminMenuStatus = 'draft' | 'published' | 'trash';

/**
 * One tree node. `Target` defaults to the stored union; a client editor that builds targets field by
 * field may widen it to its own draft shape without restating the rest of the node.
 * `| undefined`: the serializer writes these keys even when empty (JSON drops them on the wire).
 */
export interface AdminMenuItemDto<Target = AdminMenuTargetDto> {
  id: string;
  label?: string | undefined;
  target: Target;
  attrs?: AdminMenuAttrsDto | undefined;
  children?: AdminMenuItemDto<Target>[] | undefined;
}

/** One menu as the admin reads it. `mode`/`html` are absent on a menu that never used HTML mode. */
export interface AdminMenuDto<Target = AdminMenuTargetDto> {
  id: string;
  workspaceId: string;
  slug: string;
  title: string;
  status: AdminMenuStatus;
  items: AdminMenuItemDto<Target>[];
  mode?: AdminMenuMode;
  html?: string;
  locations: string[];
  updatedAt: string;
  version: number;
}

/** The optional HTML-mode fields a create/update body sends; an omitted field keeps the stored value. */
export interface AdminMenuAuthoringDto {
  mode?: AdminMenuMode;
  html?: string;
}

/** `GET/POST/PUT …/menus[/:id]` body. */
export interface AdminMenuEnvelope { menu: AdminMenuDto }

/** `GET …/menus` body. */
export interface AdminMenuListEnvelope { menus: AdminMenuDto[] }

/** A location binding row as answered. */
export interface AdminMenuBindingDto {
  workspaceId: string;
  locationKey: string;
  menuId: string;
  boundAt: string;
}

/** `PUT …/menus/:id/location` body: the bound menu, its binding and the menu it displaced, if any. */
export interface AdminAssignLocationEnvelope {
  menu: AdminMenuDto;
  binding: AdminMenuBindingDto;
  displacedMenu: AdminMenuDto | null;
}
