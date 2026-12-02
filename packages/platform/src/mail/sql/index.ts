/** @file `@jini-ai/platform/mail/sql`: Kysely SQL adapters for the mail ports (ledgers, suppression,
 * capture, activity, feedback inbox, retention). Opt-in: importing this subpath needs `kysely`. */
export { createMailSendLedgerRepo } from "./ledger.repo.js";
export { createMailSuppressionRepo } from "./suppression.repo.js";
export { createMailSuppressionAdminRepo } from "./suppression-admin.repo.js";
export { createMailFeedbackInboxRepo } from "./feedback-inbox.repo.js";
export { createMailCaptureRepo, DEFAULT_CAPTURE_LIST, MAX_CAPTURE_LIST, type CapturedMail } from "./capture.repo.js";
export { createMailActivityRepo } from "./activity.repo.js";
export { createMailAttemptObserver, type MailAttemptObserver } from "./attempts.repo.js";
export { purgeExpiredMail, startMailRetention, MAIL_ACTIVITY_RETENTION_MS, MAIL_CAPTURE_RETENTION_MS } from "./retention.js";
export { createSiteMailFeedbackRoute } from "./site-feedback-route.js";
