/** Shared settings response DTOs; scope vocabulary comes from the settings ledger. */
/** `PUT /settings/value`: the written coordinate, its value and the ledger revision it created. */
export interface AdminSettingValueDto {
  key: string;
  scope: import("../../settings/types.js").SettingScope;
  value: unknown;
  revisionSeq: number;
}

/** `DELETE /settings/value`: the cleared coordinate reads as unset (`value: null`) again. */
export interface AdminSettingClearedDto extends AdminSettingValueDto {
  value: null;
}

/** `POST /settings/reset`: how many values one namespace reset cleared, and their revisions. */
export interface AdminSettingsResetDto {
  namespace: string;
  clearedCount: number;
  revisionSeqs: number[];
}

/** One definition-batch item's outcome (`op` is the requested operation, `status` its result). */
export interface AdminSettingDefinitionAppliedDto {
  key: string;
  op: string;
  status: string;
}

/** `POST /settings/definitions`: each batch item's outcome, in request order. */
export interface AdminSettingsRegisterDefinitionsDto {
  applied: AdminSettingDefinitionAppliedDto[];
}

/** The `{ data }` envelope the list reads answer (`GET /settings/effective`, `/settings/definitions`). */
export interface AdminSettingsListDto<Row> {
  data: Row[];
}
