import type { FormTransportFailure } from "./types.js";

export type FormTransportFailureCopy = Readonly<Record<FormTransportFailure, string>>;

// Shared copy keeps public localization independent of the form-validation implementation.
/** Fixed public copy never incorporates a parser exception or partially decoded answers. */
export const DEFAULT_FORM_TRANSPORT_FAILURE_COPY: FormTransportFailureCopy = {
  malformed: "Your form could not be read and has not been sent. Reload the page, enter your answers and select your files again, then submit.",
  "too-large": "Your form is too large and has not been sent. Shorten your answers or choose fewer or smaller files, then submit again.",
};
