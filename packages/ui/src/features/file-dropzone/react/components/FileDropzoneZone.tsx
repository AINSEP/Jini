import { Icon } from '../../../../react/components/Icon.js';
import { useT } from '../../../i18n/index.js';
import type { UseFileDropzoneResult } from '../hooks/useFileDropzone.js';
import { useFileDropzoneZone } from './FileDropzoneZone.hooks.js';

interface FileDropzoneZoneProps {
  dropzone: UseFileDropzoneResult;
  /** Text shown inside the zone (the prompt, or the staged names for the simple variant without remove chips). */
  zoneText: string;
  accept?: string | undefined;
  directory?: boolean | undefined;
  enablePaste?: boolean | undefined;
  disabled?: boolean;
  passive?: boolean;
  /** Already-translated hint shown inside the zone under the prompt. */
  hint?: string | undefined;
  useTHook?: typeof useT;
  useFileDropzoneZoneHook?: typeof useFileDropzoneZone;
}

/** The keyboard-activatable drag/drop/click zone of `FileDropzone`, with its nested native file input. Internal to the file-dropzone feature. */
export function FileDropzoneZone({ dropzone, zoneText, accept, directory, enablePaste, disabled = false, passive = false, hint, useTHook = useT, useFileDropzoneZoneHook = useFileDropzoneZone }: FileDropzoneZoneProps) {
  const t = useTHook();
  const interaction = fileDropzoneInteraction({ disabled, passive });

  const { onZoneKeyDown, onInputClick, directoryInputProps } = useFileDropzoneZoneHook({ dropzone, directory });

  return (
    <div
      className={`jini-file-dropzone__zone${dropzone.dragOver ? ' is-drag-over' : ''}`}
      {...interaction.accessibility}
      aria-label={fileDropzoneLabel(t, { disabled, passive, enablePaste })}
      style={interaction.style}
      data-testid="file-dropzone-zone"
      {...(interaction.canBrowse && { onClick: dropzone.openPicker, onKeyDown: onZoneKeyDown })}
      onDragEnter={dropzone.onZoneDragEnter}
      onDragOver={dropzone.onZoneDragOver}
      onDragLeave={dropzone.onZoneDragLeave}
      onDrop={dropzone.onZoneDrop}
    >
      <input
        ref={dropzone.inputRef}
        type="file"
        multiple
        disabled={!interaction.canBrowse}
        accept={accept}
        className="jini-file-dropzone__input"
        {...(interaction.canBrowse && { onClick: onInputClick, onChange: dropzone.onInputChange })}
        {...directoryInputProps}
      />
      <span className="jini-file-dropzone__icon">
        <Icon name="upload" size={19} />
      </span>
      <span className="jini-file-dropzone__prompt">{zoneText}</span>
      {hint ? <span className="jini-file-dropzone__hint">{hint}</span> : null}
    </div>
  );
}

function fileDropzoneInteraction({ disabled, passive }: { disabled: boolean; passive: boolean }) {
  const canBrowse = !disabled && !passive;
  return {
    canBrowse,
    accessibility: {
      // A passive zone accepts drops but has no button action to announce.
      role: passive && !disabled ? 'group' : 'button',
      tabIndex: canBrowse ? 0 : undefined,
      'aria-disabled': disabled || undefined,
    },
    style: disabled ? { color: 'var(--jini-text-disabled)', cursor: 'not-allowed' } : undefined,
  };
}

function fileDropzoneLabel(t: ReturnType<typeof useT>, { disabled, passive, enablePaste }: {
  disabled: boolean;
  passive: boolean;
  enablePaste: boolean | undefined;
}) {
  if (disabled) return t('File uploads disabled');
  if (passive) return enablePaste ? t('Drag & drop or paste') : t('Drag & drop');
  return t('Add files — drag and drop{paste}, or click to browse', {
    paste: enablePaste ? t(', paste') : '',
  });
}
