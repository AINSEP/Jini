import { DRAFT_TEST_SCOPE } from '../../constants.js';
import type { SourceConfigDependencies } from '../../ports.js';
import type { SourceConfigItem, SourceFieldSpec, SourceTrustOption } from '../../types.js';
import { useWiredSourceConfigList, type SourceConfigListController } from '../hooks/useSourceConfigList.js';
import { useWiredSourceConfigAddForm, type SourceConfigAddFormController } from '../hooks/useSourceConfigAddForm.js';
import { SourceConfigListView, type SourceConfigListViewProps } from './SourceConfigListView.js';

export interface SourceConfigListProps<TSource extends SourceConfigItem> {
  /** Host-supplied transport adapter. Required — see `dependencies.ts`'s file-level comment for why this generic primitive has no zero-config default. */
  dependencies: SourceConfigDependencies<TSource>;
  /** Which fields the add form (and each item card's expanded detail) renders. Each of the four origin sources has a genuinely different field set — this is the seam. */
  fieldSpecs: readonly SourceFieldSpec[];
  /** Omit entirely for a source shape with no trust concept (the origin MCP-server shape has none). */
  trustOptions?: readonly SourceTrustOption[];
  title?: string;
  subtitle?: string;
  emptyMessage?: string;
  addLabel?: string;
  /**
   * This whole list's own agent handle, forwarded to `SourceConfigListView` unchanged — see that
   * component's own doc and `../../agent-handles.ts`'s "list-level scheme" for what it derives.
   * Omit and no `data-agent-*` markup is emitted for the add form or any item card.
   */
  agentHandle?: string;
  /** Custom hook overrides for dependency injection / testing. */
  useWiredSourceConfigList?: typeof useWiredSourceConfigList;
  useWiredSourceConfigAddForm?: typeof useWiredSourceConfigAddForm;
}

/**
 * `SourceConfigList<TSource>` — the generic "add a source by URL/key, set
 * trust, list, per-item test/refresh/remove" primitive. Consolidates the
 * shape independently found in the origin product's `McpClientSection.tsx`,
 * `byok/*`, `PluginsView.tsx`'s `SourcesPanel`, and `EntryShell.tsx`'s
 * `OnboardingByokSetupPanel` — see `070311a07^:packages/ui/source-map.md` (section "features/source-config-list/") for full
 * per-source provenance and every dropped behavior.
 *
 * Composes the two feature hooks + the presentational `SourceConfigListView`
 * — this file itself does no rendering logic of its own beyond wiring.
 */
export function SourceConfigList<TSource extends SourceConfigItem>({
  dependencies, fieldSpecs, trustOptions, title, subtitle, emptyMessage, addLabel, agentHandle,
  useWiredSourceConfigList: useWiredSourceConfigListHook = useWiredSourceConfigList,
  useWiredSourceConfigAddForm: useWiredSourceConfigAddFormHook = useWiredSourceConfigAddForm,
}: SourceConfigListProps<TSource>) {
  const list = useWiredSourceConfigListHook<TSource>({ dependencies });
  const addForm = useWiredSourceConfigAddFormHook<TSource>({ dependencies, fieldSpecs, onAdded: list.addSourceToList });
  return (
    <SourceConfigListView<TSource>
      fieldSpecs={fieldSpecs} sources={list.sources} loading={list.loading} loadError={list.error}
      capabilities={list.capabilities} pendingKeys={list.pendingKeys} testResults={list.testResults}
      addForm={sourceConfigDraftViewProps({ list, addForm }, { addLabel })}
      onRefresh={(id) => void list.refresh(id)} onRemove={(id) => void list.remove(id).catch(() => { /* The controller reports the removal error. */ })}
      onTrustChange={(id, trust) => void list.setTrust(id, trust)} onTest={(id) => void list.test(id)}
      onUpdate={(id, patch) => list.update(id, patch)}
      {...(trustOptions ? { trustOptions } : {})} {...(title ? { title } : {})}
      {...(subtitle ? { subtitle } : {})} {...(emptyMessage ? { emptyMessage } : {})}
      {...(agentHandle ? { agentHandle } : {})}
    />
  );
}

/** The add form tests current unsaved fields under a separate pending/result scope. */
function sourceConfigDraftViewProps<TSource extends SourceConfigItem>(
  { list, addForm }: { list: SourceConfigListController<TSource>; addForm: SourceConfigAddFormController },
  { addLabel }: { addLabel?: string | undefined } = {},
): SourceConfigListViewProps<TSource>['addForm'] {
  return {
    values: addForm.values, trust: addForm.trust, validation: addForm.validation,
    submitAttempted: addForm.submitAttempted, submitting: addForm.submitting, submitError: addForm.submitError,
    onFieldChange: addForm.setField, onTrustChange: addForm.setTrust, onSubmit: () => void addForm.submit(),
    // Test-before-save: tests the CURRENT draft values, not a persisted
    // item — there is no id yet (see `ports.ts`'s `testSource` doc
    // comment). Pending/result state for this case is tracked under
    // `DRAFT_TEST_SCOPE` by `useSourceConfigList.test`.
    canTest: list.capabilities.canTest, testing: list.isPending(DRAFT_TEST_SCOPE, 'test'),
    onTest: () => void list.test(undefined, addForm.values),
    ...(list.testResults[DRAFT_TEST_SCOPE] ? { testResult: list.testResults[DRAFT_TEST_SCOPE] } : {}),
    ...(addLabel ? { addLabel } : {}),
  };
}
