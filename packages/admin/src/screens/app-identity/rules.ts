/** @file Pure logic for the app identity screen. */

/** What a person can set about the app. Empty `iconUrl` or `webAddress` means none. */
export interface AppIdentity {
  name: string;
  iconUrl: string;
  webAddress: string;
}

export const EMPTY_APP_IDENTITY: AppIdentity = { name: '', iconUrl: '', webAddress: '' };

export function trimAppIdentity({ identity }: { identity: AppIdentity }, _options: Record<string, never> = {}): AppIdentity {
  return { name: identity.name.trim(), iconUrl: identity.iconUrl.trim(), webAddress: identity.webAddress.trim() };
}

/** Why the draft cannot be saved, or `null` when it can. */
export function appIdentityProblem({ identity }: { identity: AppIdentity }, _options: Record<string, never> = {}): string | null {
  const { name, webAddress } = trimAppIdentity({ identity });
  if (!name) return 'Enter a name.';
  if (webAddress && !/^https?:\/\/[^\s/]+\S*$/i.test(webAddress)) return 'Enter a web address starting with http:// or https://, or leave it empty.';
  return null;
}

export function isAppIdentityDirty({ saved, draft }: { saved: AppIdentity; draft: AppIdentity }, _options: Record<string, never> = {}): boolean {
  return saved.name !== draft.name || saved.iconUrl !== draft.iconUrl || saved.webAddress !== draft.webAddress;
}

/** Keeps the thrown text and its code, so a failure can be reported from the screen alone. */
export function describeAppIdentityError({ error, fallbackCode }: { error: unknown; fallbackCode: string }, _options: Record<string, never> = {}): string {
  const { message, code } = (typeof error === 'object' && error !== null ? error : {}) as { message?: unknown; code?: unknown };
  const text = typeof message === 'string' && message ? message : String(error);
  return `${text} (${typeof code === 'string' && code ? code : fallbackCode})`;
}
