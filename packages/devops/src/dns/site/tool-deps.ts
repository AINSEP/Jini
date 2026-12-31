import type { AuthorizeFn } from "@jini-ai/core/contracts/events";
import type { ToolHandler } from "@jini-ai/core";
import type { HumanConfirmToolSteps } from "@jini-ai/core/contracts/site/human-confirm";
import type { AuthoritativeDnsPort, DnsProviderContext, DnsProviderRegistry, DnsRegistrarConnection } from "../index.js";
import type { DomainBindingStore } from "./binding.repo.js";
import type { MailRequirementsPort } from "./mail-requirements.js";
import type { SenderDomainVerificationPort } from "@jini-ai/core/contracts/mail";

/** Workspace authorization plus the DNS kernel ports built in the composition root. */
export interface DnsChangeToolDeps {
  workspaceId: string;
  authorize: AuthorizeFn;
  registry: DnsProviderRegistry;
  resolver: AuthoritativeDnsPort;
  context: DnsProviderContext;
  /** Absent when the composition has no content database (hermetic roots): `dns_verify` refuses. */
  bindings?: DomainBindingStore;
  /** The resolved mailer's `domainRequirements` (`include: ["mail"]`). Absent: that include refuses. */
  mailRequirements?: MailRequirementsPort;
  /** The mail provider's own sender-domain verdict, for `mail_dns_status`. Absent: reported as `null`. */
  senderDomainVerification?: SenderDomainVerificationPort;
  now: () => number;
  /** The saved registrar connection for a domain. Absent or `null`: `dns_replace_nameservers` returns manual steps. */
  registrarFor?: (required: { domain: string }) => Promise<DnsRegistrarConnection | null>;
  /** The host's approval card. Without it `dns_replace_nameservers` refuses rather than write unasked. */
  approvalToolHandler?: <Prepared>(steps: HumanConfirmToolSteps<Prepared>, optional: { flag: string }) => ToolHandler;
}

