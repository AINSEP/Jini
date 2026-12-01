import { OAuthError } from './errors.js';
import type { OAuthAppOptions } from '@jini-ai/core/contracts/oauth';
/** Fail before effects when an application has not supplied its client identity. */
export function assertOAuthAppOptions(options: OAuthAppOptions): void {
    for (const key of ['clientDisplayName', 'softwareId'] as const) {
        if (typeof options?.[key] !== 'string' || options[key].trim() === '') {
            throw invalidOption(key);
        }
    }
    if (!Array.isArray(options.redirectUris))
        throw invalidOption('redirectUris');
    for (const uri of options.redirectUris) {
        // Preserve the package's Node 20 URL API while refusing parse failures without a catch.
        if (typeof uri !== 'string' || !URL.canParse(uri) || new URL(uri).hash !== '')
            throw invalidOption('redirectUris');
    }
}
function invalidOption(key: string): OAuthError {
    return new OAuthError({
        code: 'OAUTH_INVALID_REQUEST', message: `OAuth client option '${key}' is required and must be valid`,
        operatorAction: 'Supply the application identity and registered callback URLs explicitly.'
    });
}
