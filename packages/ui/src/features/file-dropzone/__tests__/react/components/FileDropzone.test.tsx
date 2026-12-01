import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { FileDropzone, defaultFileDropzoneHooks } from '../../../react/components/FileDropzone.js';
import { I18nProvider, type useT } from '../../../../i18n/index.js';

function file(name: string, type = '', size = 10): File {
  return new File([new Uint8Array(size)], name, { type });
}

function dataTransfer(files: File[]): DataTransfer {
  return { items: [], files } as unknown as DataTransfer;
}

/** A translator that is visibly not the key, so the assertion proves the injected hook ran. */
const useQuotingT: typeof useT = () => (key) => `«${key}»`;

describe('FileDropzone', () => {
  it('renders a default prompt with no paste mention when enablePaste is not set', () => {
    render(<FileDropzone onFiles={vi.fn()} />);
    expect(screen.getByText('Drag & drop or browse')).toBeInTheDocument();
  });

  it('renders a paste-aware default prompt when enablePaste is set', () => {
    render(<FileDropzone onFiles={vi.fn()} enablePaste />);
    expect(screen.getByText('Drag & drop, paste, or browse')).toBeInTheDocument();
  });

  it('renders a custom prompt when supplied', () => {
    render(<FileDropzone onFiles={vi.fn()} prompt="Drop your brand assets" />);
    expect(screen.getByText('Drop your brand assets')).toBeInTheDocument();
  });

  it('renders the optional label heading', () => {
    render(<FileDropzone onFiles={vi.fn()} label="Local code" />);
    expect(screen.getByText('Local code')).toBeInTheDocument();
  });

  it('omits the label heading when not supplied', () => {
    const { container } = render(<FileDropzone onFiles={vi.fn()} />);
    expect(container.querySelector('.jini-file-dropzone__label')).toBeNull();
  });

  it('shows helper text inside the zone for the bare/rich variant (no names)', () => {
    render(<FileDropzone onFiles={vi.fn()} helper="Up to 12 MB each" />);
    const hint = screen.getByText('Up to 12 MB each');
    expect(hint).toHaveClass('jini-file-dropzone__hint');
  });

  it('a click on the zone opens the file picker exactly once (no double-open via the nested input bubbling back)', async () => {
    render(<FileDropzone onFiles={vi.fn()} />);
    const input = document.querySelector('.jini-file-dropzone__input') as HTMLInputElement;
    const clickSpy = vi.spyOn(input, 'click');
    await userEvent.click(screen.getByTestId('file-dropzone-zone'));
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it('Enter on the zone opens the file picker', () => {
    render(<FileDropzone onFiles={vi.fn()} />);
    const input = document.querySelector('.jini-file-dropzone__input') as HTMLInputElement;
    const clickSpy = vi.spyOn(input, 'click');
    fireEvent.keyDown(screen.getByTestId('file-dropzone-zone'), { key: 'Enter' });
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it('Space on the zone opens the file picker', () => {
    render(<FileDropzone onFiles={vi.fn()} />);
    const input = document.querySelector('.jini-file-dropzone__input') as HTMLInputElement;
    const clickSpy = vi.spyOn(input, 'click');
    fireEvent.keyDown(screen.getByTestId('file-dropzone-zone'), { key: ' ' });
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it('a key other than Enter/Space on the zone does nothing', () => {
    render(<FileDropzone onFiles={vi.fn()} />);
    const input = document.querySelector('.jini-file-dropzone__input') as HTMLInputElement;
    const clickSpy = vi.spyOn(input, 'click');
    fireEvent.keyDown(screen.getByTestId('file-dropzone-zone'), { key: 'a' });
    expect(clickSpy).not.toHaveBeenCalled();
  });

  it('drag enter/leave toggles the is-drag-over class on the zone', () => {
    render(<FileDropzone onFiles={vi.fn()} />);
    const zone = screen.getByTestId('file-dropzone-zone');
    expect(zone).not.toHaveClass('is-drag-over');
    fireEvent.dragEnter(zone, { dataTransfer: dataTransfer([]) });
    expect(zone).toHaveClass('is-drag-over');
    fireEvent.dragLeave(zone, { dataTransfer: dataTransfer([]) });
    expect(zone).not.toHaveClass('is-drag-over');
  });

  it('an end-to-end drop stages the dropped files via onFiles', async () => {
    const onFiles = vi.fn();
    render(<FileDropzone onFiles={onFiles} />);
    const zone = screen.getByTestId('file-dropzone-zone');
    const f = file('dropped.png', 'image/png');
    fireEvent.drop(zone, { dataTransfer: dataTransfer([f]) });
    await vi.waitFor(() => expect(onFiles).toHaveBeenCalledWith([f]));
  });

  it('an end-to-end file-input change stages the picked files via onFiles', () => {
    const onFiles = vi.fn();
    render(<FileDropzone onFiles={onFiles} />);
    const input = document.querySelector('.jini-file-dropzone__input') as HTMLInputElement;
    const f = file('picked.txt');
    Object.defineProperty(input, 'files', { value: [f], configurable: true });
    fireEvent.change(input);
    expect(onFiles).toHaveBeenCalledWith([f]);
  });

  it('sets the accept attribute on the native input', () => {
    render(<FileDropzone onFiles={vi.fn()} accept=".fig" />);
    expect(document.querySelector('.jini-file-dropzone__input')).toHaveAttribute('accept', '.fig');
  });

  it('sets webkitdirectory/directory attributes when directory is true', () => {
    render(<FileDropzone onFiles={vi.fn()} directory />);
    const input = document.querySelector('.jini-file-dropzone__input')!;
    expect(input).toHaveAttribute('webkitdirectory');
    expect(input).toHaveAttribute('directory');
  });

  it('omits the directory attributes by default', () => {
    render(<FileDropzone onFiles={vi.fn()} />);
    const input = document.querySelector('.jini-file-dropzone__input')!;
    expect(input).not.toHaveAttribute('webkitdirectory');
  });

  it('translates label, prompt, helper and the zone aria-label end-to-end under I18nProvider', () => {
    render(
      <I18nProvider
        dictionaries={{
          fr: {
            'Local code': 'Code local',
            'Choose a folder': 'Choisir un dossier',
            'Up to 12 MB each': "Jusqu'à 12 Mo chacun",
            'Browse folder': 'Parcourir le dossier',
            'Select from library': 'Choisir dans la bibliothèque',
            'Add files — drag and drop{paste}, or click to browse': 'Ajouter des fichiers — glisser-déposer{paste}',
            ', paste': ', coller',
          },
        }}
        initialLocale="fr"
      >
        <FileDropzone
          onFiles={vi.fn()}
          label="Local code"
          prompt="Choose a folder"
          helper="Up to 12 MB each"
          enablePaste
        />
      </I18nProvider>,
    );
    expect(screen.getByText('Code local')).toBeInTheDocument();
    expect(screen.getByText('Choisir un dossier')).toBeInTheDocument();
    expect(screen.getByText("Jusqu'à 12 Mo chacun")).toBeInTheDocument();
    expect(screen.getByTestId('file-dropzone-zone')).toHaveAttribute(
      'aria-label',
      'Ajouter des fichiers — glisser-déposer, coller',
    );
  });
});

describe('FileDropzone 4-pattern hook override test suite', () => {
  it('Pattern 1 — State 1: Idle state via useFileDropzone hook override', () => {
    const customDropzoneHook = () => ({
      inputRef: { current: null },
      dragOver: false,
      openPicker: vi.fn(),
      onZoneDragEnter: vi.fn(),
      onZoneDragOver: vi.fn(),
      onZoneDragLeave: vi.fn(),
      onZoneDrop: vi.fn(),
      onInputClick: vi.fn(),
      onInputChange: vi.fn(),
    });

    render(<FileDropzone onFiles={vi.fn()} useFileDropzone={customDropzoneHook as any} />);

    const zone = screen.getByTestId('file-dropzone-zone');
    expect(zone).not.toHaveClass('is-drag-over');
  });

  it('Pattern 2 — State 2: Active drag-over state via useFileDropzone hook override', () => {
    const customDropzoneHook = () => ({
      inputRef: { current: null },
      dragOver: true,
      openPicker: vi.fn(),
      onZoneDragEnter: vi.fn(),
      onZoneDragOver: vi.fn(),
      onZoneDragLeave: vi.fn(),
      onZoneDrop: vi.fn(),
      onInputClick: vi.fn(),
      onInputChange: vi.fn(),
    });

    render(<FileDropzone onFiles={vi.fn()} useFileDropzone={customDropzoneHook as any} />);

    const zone = screen.getByTestId('file-dropzone-zone');
    expect(zone).toHaveClass('is-drag-over');
  });

  it('renders the translator supplied through useTHook', () => {
    render(<FileDropzone onFiles={vi.fn()} hooks={{ ...defaultFileDropzoneHooks, useT: useQuotingT }} />);
    expect(screen.getByText('«Drag & drop or browse»')).toBeInTheDocument();
  });

});
