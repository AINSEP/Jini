import type { ToolMetadataById } from '../tool-metadata-types.js';
import type { ToolApprovalPolicy } from '../contracts/site/tool-metadata-approval-policy.js';

export const toolMetadata = {
  "domain_check_dns": {
    title: "Check custom domain routing",
    search: {
      keywords: "custom domain DNS points wrong host hosting compare target mismatch apex www publish destination pointing deploy expected",
      queries: [
        "Does my custom domain point at the right host?",
        "Compare my domain DNS against the hosting address.",
        "Is www pointing to the deploy target?",
        "Check whether the apex DNS matches my publish destination.",
        "Why is the domain pointing at a different hosting IP?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "domain_lookup_dns": {
    title: "Look up public DNS records",
    search: {
      keywords: "domain DNS dig lookup resolve records A AAAA CNAME MX TXT NS nameservers IP ACME DKIM DMARC propagation apex www mail verification challenge _acme-challenge _dmarc _domainkey",
      queries: [
        "What DNS records does my domain have?",
        "Show the A and AAAA IP addresses for the apex and www.",
        "Look up the MX and TXT records for my domain.",
        "Which nameservers handle this domain?",
        "Look up ACME challenge CNAME and DKIM or DMARC TXT records.",
        "Has the DNS change propagated yet?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "domain_tls_status": {
    title: "Check website certificate trust",
    search: {
      keywords: "domain TLS SSL HTTPS certificate status valid trust trusted expired hostname mismatch security",
      queries: [
        "Is the TLS certificate for my domain valid?",
        "Check my SSL certificate status.",
        "Is HTTPS trusted on this domain?",
        "Check whether a browser will trust my site over HTTPS.",
        "Does the certificate match the domain hostname?",
        "Has my site's certificate expired?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "dns_plan": {
    title: "Plan changes to DNS records",
    search: {
      keywords: "DNS plan compare existing proposed required changes protected conflicts blockers delegation zone connect custom domain provider records needed nameserver registrar spf dkim dmarc mx verification set up",
      queries: [
        "What DNS changes does my domain need?",
        "Plan the DNS records for connecting my custom domain.",
        "Compare the mail provider’s required records against what is already in my zone.",
        "Is my domain delegated to the right nameservers?",
        "Which records must I add for my mail provider's SPF, DKIM and DMARC?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "dns_instructions": {
    title: "Get copyable DNS instructions",
    search: {
      keywords: "DNS instructions copy paste enter fields records registrar control panel manual table hostname value priority steps rows add host how to set up",
      queries: [
        "Give me the DNS records to enter at my registrar.",
        "What exactly do I type into my DNS host?",
        "Show copyable DNS rows for my domain setup.",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "dns_verify": {
    title: "Track DNS record propagation",
    search: {
      keywords: "DNS verify recheck track tracking propagation live records authoritative nameservers custom domain verification entered done status propagated required binding",
      queries: [
        "I added the DNS records, are they live yet?",
        "Verify the required DNS records on the authoritative nameservers.",
        "Track whether my domain's records have propagated.",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "dns_replace_nameservers": {
    title: "Replace a domain's nameservers",
    summary: "This changes which DNS host answers for the whole domain, including its website and email.",
    search: {
      keywords: "change replace nameservers NS registrar delegate delegation move DNS host domain",
      queries: [
        "Change the nameservers for my domain.",
        "Point my domain at new nameservers through the registrar.",
        "Move my domain's DNS to another host.",
      ],
    },
    approval: { class: 'publish', confirmation: 'plan' },
  },
  "mail_dns_status": {
    title: "Check email DNS status",
    search: {
      keywords: "email mail DNS sender domain SPF DKIM DMARC MX verification status missing mismatch provider sending records verified check",
      queries: [
        "Are my email DNS records set up correctly?",
        "Which SPF, DKIM or DMARC records are missing for my sender domain?",
        "Has my mail provider verified my sending domain?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "mail_dns_verify": {
    title: "Track email DNS propagation",
    search: {
      keywords: "email mail dns sender domain records verify recheck check again track propagation entered spf dkim dmarc",
      queries: [
        "I added the email DNS records. Check them and save the verification status.",
        "Start tracking my sender domain's mail records until they propagate.",
        "Refresh the saved DNS check for email sending after I added the DKIM records.",
        "I added the email DNS records, check them again.",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
