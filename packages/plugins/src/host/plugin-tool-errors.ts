/** Canonical installer refusal shared by portable tools and filesystem adapters. */
export class PluginInstallError extends Error {
  constructor(public readonly code: string, message: string) { super(message); this.name = "PluginInstallError"; }
}
/** Canonical source refusal shared by portable tools and filesystem adapters. */
export class PluginSourceError extends Error {
  constructor(public readonly code: string, message: string) { super(message); this.name = 'PluginSourceError'; }
}

/** Host-authored copy for an installed update waiting on the owner's approval. */
export class PluginReloadApprovalRequiredError extends Error {
  readonly code = 'PLUGIN_RELOAD_APPROVAL_REQUIRED';

  constructor(message: string) {
    super(message);
    this.name = 'PluginReloadApprovalRequiredError';
  }
}
