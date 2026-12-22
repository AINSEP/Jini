import { MediaDialog } from './MediaDialog.js';
import { Button, TextField } from '../../../react/kit.js';
import type { useEditMediaPanel } from '../hooks/EditMediaPanel.hooks.js';
import type { EditMediaPanelProps } from '../hooks/EditMediaPanel.hooks.js';
import { UploadButton } from './UploadButton.js';
/** The view-model hook is a required prop: each mount names the hook it wires, so a missing
 * injection fails to compile instead of silently falling back to a built-in hook. */
export function EditMediaPanel({ useEditMediaPanelHook, ...props }: EditMediaPanelProps & { useEditMediaPanelHook: typeof useEditMediaPanel }) {
  const vm = useEditMediaPanelHook(props);
  return (
    <MediaDialog className="jini-media-edit-dialog" attrs={{ 'data-jini-part': 'media.editor', 'data-agent-element': 'media-edit-dialog' }}
      title={vm.title} open onClose={vm.close} pending={vm.saving}>
      <section className="jini-media-edit-modal-body" data-agent-element="media-edit-panel">
        <div className="jini-field-group">{vm.fieldRows.map(row => <div className={row.className} key={row.id}>{row.fields.map(field => <TextField key={field.fieldId} {...field} disabled={vm.saving} />)}</div>)}</div>
        {vm.hint && <p className="jini-field-error" role="status">{vm.hint}</p>}
        {vm.copies.map(row => <div className="jini-field" key={row.id} data-jini-part="media.editor.reference">
          <span className="jini-field-label">{row.label}</span><div className="jini-field-readonly-row">{row.isLink ? <a className="jini-field-mono jini-field-readonly" href={row.value} target="_blank" rel="noreferrer">{row.value}</a> : <code className="jini-field-mono jini-field-readonly">{row.value}</code>}
          <Button variant="ghost" attrs={row.attrs} onPress={row.copy}>{row.buttonLabel}</Button></div>
        </div>)}
        {/* Replace is an owner-requested capability legacy never had, so it sits last,
            below the legacy fields, and omits the alt input replacement never sends. */}
        {vm.canReplace && <div ref={vm.replaceRef} className="jini-media-replace-controls" data-jini-part="media.editor.replace"><UploadButton multiple={false} label="Replace file" upload={vm.replace} withAlt={false} disabled={vm.saving} /></div>}
        {vm.snapshot?.error && <p className="jini-save-error" role="alert">{vm.snapshot.error}</p>}
        <div className="jini-editor-actions" data-jini-part="media.actions">
        <Button attrs={{ 'data-jini-part': 'media.editor.save', 'data-agent-element': 'media-edit-save' }} onPress={vm.onSave} pending={vm.saving}>Save</Button>
        <Button variant="secondary" attrs={{ 'data-jini-part': 'media.editor.cancel', 'data-agent-element': 'media-edit-cancel' }} onPress={vm.close} disabled={vm.saving}>Cancel</Button>
        {vm.onDelete && <Button variant="danger" attrs={{ 'data-jini-part': 'media.editor.delete', 'data-agent-element': 'media-edit-delete' }} onPress={vm.onDelete} disabled={vm.saving}>Delete permanently</Button>}
        </div>
      </section>
    </MediaDialog>
  );
}
