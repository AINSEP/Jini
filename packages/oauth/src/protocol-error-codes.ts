/** Only protocol vocabulary may enter public text or metadata; identifier syntax is not trust.
 * Token requests use the narrow set; registration, device authorization and callbacks extend it.
 * No provider value extends either allowlist. */
export const TOKEN_ERROR_CODES: ReadonlySet<string> = new Set([
    'invalid_request', 'invalid_client', 'invalid_grant', 'unauthorized_client',
    'unsupported_grant_type', 'invalid_scope', 'invalid_target', 'access_denied',
    'server_error', 'temporarily_unavailable', 'authorization_pending', 'slow_down',
    'expired_token', 'invalid_dpop_proof', 'use_dpop_nonce',
]);
export const OAUTH_PROTOCOL_ERROR_CODES: ReadonlySet<string> = new Set([
    ...TOKEN_ERROR_CODES, 'unsupported_response_type', 'invalid_redirect_uri',
    'invalid_client_metadata', 'invalid_software_statement', 'unapproved_software_statement',
]);
