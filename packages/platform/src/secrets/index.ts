export type { SealedSecret } from "@jini-ai/core/contracts/vault";
export { AesGcmSecretSealer, LegacyUnboundAesGcmSecretSealer, SecretOpenError, SECRET_OPEN_FAILED } from "./secret-sealer.aesgcm.js";
export { sealWithPassphrase, openWithPassphrase } from "./passphrase-envelope.js";
export { EnvOrFileKeyring } from "./keyring.env.js";
export type { EnvOrFileKeyringRequired, EnvOrFileKeyringOptions } from "./keyring.env.js";

// Canonical public names; the implementation bindings retain compatibility for direct consumers.
 // site-key-legacy: implementation binding; remove on/after 2026-11-01
export { FixedRootKeyKeyring as FixedSiteKeyKeyring } from "./keyring.env.js"; // site-key-legacy: implementation binding; remove on/after 2026-11-01
export { UnusableRootKeyError as UnusableSiteKeyError } from "./keyring.env.js"; // site-key-legacy: implementation binding; remove on/after 2026-11-01
export { RootKeyFileAlreadyExistsError as SiteKeyFileAlreadyExistsError } from "./keyring.env.js"; // site-key-legacy: implementation binding; remove on/after 2026-11-01
export { parseRootKeyHex as parseSiteKeyHex } from "./keyring.env.js"; // site-key-legacy: implementation binding; remove on/after 2026-11-01
export { fingerprintRootKeyHex as fingerprintSiteKeyHex } from "./keyring.env.js"; // site-key-legacy: implementation binding; remove on/after 2026-11-01
export { generateFileRootKey as generateFileSiteKey } from "./keyring.env.js"; // site-key-legacy: implementation binding; remove on/after 2026-11-01
export { deriveFromRootKey as deriveFromSiteKey } from "./keyring.env.js"; // site-key-legacy: implementation binding; remove on/after 2026-11-01
export { deriveSigningSecretFromRootKey as deriveSigningSecretFromSiteKey } from "./keyring.env.js"; // site-key-legacy: implementation binding; remove on/after 2026-11-01
export type { RootKeyEnvironmentPort as SiteKeyEnvironmentPort } from "./keyring.env.js"; // site-key-legacy: implementation binding; remove on/after 2026-11-01
export type { RootKeyRejection as SiteKeyRejection } from "./keyring.env.js"; // site-key-legacy: implementation binding; remove on/after 2026-11-01
export type { ParsedRootKeyHex as ParsedSiteKeyHex } from "./keyring.env.js"; // site-key-legacy: implementation binding; remove on/after 2026-11-01
export type { RootKeyStatus as SiteKeyStatus } from "./keyring.env.js"; // site-key-legacy: implementation binding; remove on/after 2026-11-01
export type { RootKeyReveal as SiteKeyReveal } from "./keyring.env.js"; // site-key-legacy: implementation binding; remove on/after 2026-11-01
export type { GeneratedFileRootKey as GeneratedFileSiteKey } from "./keyring.env.js"; // site-key-legacy: implementation binding; remove on/after 2026-11-01

// Published host consumers still import this spelling.
export { FixedRootKeyKeyring } from "./keyring.env.js";
export { formatAad } from "./aad.js";
export { defaultPlatformMessages } from "../messages.js";
export type { PlatformMessages } from "../messages.js";

export * from "./credential-token.js";
export { inspectRootKeyMaterial as inspectSiteKeyMaterial } from "./keyring.env.js"; // site-key-legacy: implementation binding; remove on/after 2026-11-01
export { revealRootKeyMaterial as revealSiteKeyMaterial } from "./keyring.env.js"; // site-key-legacy: implementation binding; remove on/after 2026-11-01
export { UnusableRootKeyError } from "./keyring.env.js"; // site-key-legacy: deprecated alias; remove on/after 2026-11-01
export { RootKeyFileAlreadyExistsError } from "./keyring.env.js"; // site-key-legacy: deprecated alias; remove on/after 2026-11-01
export { parseRootKeyHex } from "./keyring.env.js"; // site-key-legacy: deprecated alias; remove on/after 2026-11-01
export { fingerprintRootKeyHex } from "./keyring.env.js"; // site-key-legacy: deprecated alias; remove on/after 2026-11-01
export { inspectRootKeyMaterial } from "./keyring.env.js"; // site-key-legacy: deprecated alias; remove on/after 2026-11-01
export { revealRootKeyMaterial } from "./keyring.env.js"; // site-key-legacy: deprecated alias; remove on/after 2026-11-01
export { generateFileRootKey } from "./keyring.env.js"; // site-key-legacy: deprecated alias; remove on/after 2026-11-01
export { deriveFromRootKey } from "./keyring.env.js"; // site-key-legacy: deprecated alias; remove on/after 2026-11-01
export { deriveSigningSecretFromRootKey } from "./keyring.env.js"; // site-key-legacy: deprecated alias; remove on/after 2026-11-01
