/**
 * @file The trusted template port and the host digest seam.
 *
 * The producer turns a notify request into a canonical event identity and hands that string to
 * an injected {@link NotificationEventDigest}. Only the digest is stored, never the identity
 * text, so raw template variables cannot be recovered from a persisted event row.
 */

/** Rendered content. Only the trusted producer path produces it. */
export interface NotificationContent {
  readonly title: string;
  readonly body: string;
}

/**
 * Resolves a template id and its variables into display content.
 *
 * The host supplies this port on the producer side. Clients never receive it, so raw template
 * variables cannot be rendered by (or read from) a member device.
 */
export interface NotificationTemplateSource {
  render(required: {
    readonly templateId: string;
    readonly variables: Readonly<Record<string, string>>;
    readonly category: string;
  }): NotificationContent;
}

/**
 * An established, irreversible digest supplied by the host (for example SHA-256 from its own
 * platform or crypto adapter). Universal Jini code must not import `node:crypto`, and this
 * package deliberately implements no hash of its own.
 *
 * The digest is the event's idempotency identity: an exact replay must produce the same digest,
 * and a different payload must not.
 */
export interface NotificationEventDigest {
  digest(required: { readonly text: string }): string;
}
