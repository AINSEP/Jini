/** Safe credential recognition and connection status shared by server and browser consumers. */

export interface CredentialTokenHint { length: number; last4: string | null }

export type CredentialConnection = 'connected' | 'auth' | 'timeout' | 'unreachable' | 'saved';
