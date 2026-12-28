/** The forms module binds notification jobs to the shared outbox; other mail lanes still need wiring. */
import { FORM_EMAIL_CAPABILITY } from "../delivery/deliver-email.js";

/** Existing notification jobs use the forms lane. Templated mail requires its own installed worker. */
export const formsMailOutboxReady = (
  { capabilityName }: { capabilityName: string },
  { formEmailOutboxReady = false }: { formEmailOutboxReady?: boolean } = {},
): boolean => capabilityName === "forms" || (capabilityName === FORM_EMAIL_CAPABILITY && formEmailOutboxReady);
