export { buildVaultAad } from "./vault.aad.js";
export { createVaultMetaParsers, isCopyableKind } from "./vault.meta.js";
export { SecretsVaultService, type VaultServiceDeps, type VaultCopyInput } from "./vault.service.js";
export type { VaultPutInput, VaultRotateOptions } from "@jini-ai/core/contracts/site/secrets-credential-sets";
export { VaultResealRefusedError, type VaultResealRefusalStep } from "./vault.reseal-refused.js";
export { InMemoryVaultRepo } from "./vault.repo.memory.js";
export { captureVaultArchive, prepareVaultArchiveRestore, type VaultArchiveEntry } from "./vault-archive.js";
export { matchingCredentialProviderIds, selectCredentialForProvider, suggestCredentialWorksFor,
  normalizeCredentialWorksFor, type CredentialProviderDescriptor, type MatchableCredential } from "./provider-matches.js";
export { createStoreKeyring, protectStorage, type StorageFailureSource } from "./store-vault-guards.js";
