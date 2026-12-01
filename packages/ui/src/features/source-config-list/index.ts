export {
  sourceConfigActionHandle,
  sourceConfigAgentProps,
  sourceConfigFieldHandle,
} from './agent-handles.js';
export type { SourceConfigAgentPropsOptions } from './agent-handles.js';
export {
  MASK_CHAR,
  MASKED_VALUE_MIN_MASK_LENGTH,
  MASKED_VALUE_VISIBLE_SUFFIX_LENGTH,
} from './constants.js';
export {
  createFakeSourceConfigDependencies,
  createFakeSourceConfigPort,
  type FakeSourceConfigPortOptions,
} from './dependencies.js';
export type { SourceConfigDependencies, SourceConfigPort } from './ports.js';
export {
  emptySourceDraft,
  issueForField,
  maskFieldValue,
  removeSourceById,
  sourceDisplayLabel,
  updateSourceById,
  upsertSourceById,
  validateSourceDraft,
} from './rules.js';
export type {
  AddSourceInput,
  AddSourceResult,
  SourceActionKind,
  SourceConfigItem,
  SourceDraftIssue,
  SourceDraftValidation,
  SourceFieldKind,
  SourceFieldOption,
  SourceFieldSpec,
  SourceFieldValues,
  SourceTestResult,
  SourceTrustOption,
} from './types.js';

export { useSourceConfigList, useWiredSourceConfigList } from './react/hooks/useSourceConfigList.js';
export { useSourceConfigAddForm, useWiredSourceConfigAddForm } from './react/hooks/useSourceConfigAddForm.js';
export { SourceConfigField } from './react/components/SourceConfigField.js';
export type { SourceConfigFieldProps } from './react/components/SourceConfigField.js';
export { SourceConfigAddForm } from './react/components/SourceConfigAddForm.js';
export type { SourceConfigAddFormProps } from './react/components/SourceConfigAddForm.js';
export { SourceConfigItemCard } from './react/components/SourceConfigItemCard.js';
export type { SourceConfigItemCardProps } from './react/components/SourceConfigItemCard.js';
