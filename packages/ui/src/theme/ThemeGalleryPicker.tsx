import type { ReactNode } from 'react';

export interface ThemeGalleryItem {
  id: string;
  name: string;
  /** Decorative preview. Supply noninteractive content. */
  preview: ReactNode;
  swatches: readonly string[];
}

export interface ThemeGalleryPickerProps {
  items: readonly ThemeGalleryItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  ariaLabel: string;
}

/** A controlled picker for the host's named themes. Import @jini-ai/ui/styles/theme-gallery.css. */
export function ThemeGalleryPicker({ items, selectedId, onSelect, ariaLabel }: ThemeGalleryPickerProps) {
  return (
    <div className="jini-theme-gallery" role="group" aria-label={ariaLabel}>
      {items.map(({ id, name, preview, swatches }) => (
        <button
          key={id}
          type="button"
          className="jini-theme-gallery__item"
          aria-pressed={id === selectedId}
          onClick={() => onSelect(id)}
        >
          <span className="jini-theme-gallery__preview" aria-hidden="true">{preview}</span>
          <span className="jini-theme-gallery__name">{name}</span>
          <span className="jini-theme-gallery__swatches" aria-hidden="true">
            {swatches.map((color, index) => (
              // Swatch positions can repeat a color and have no identity outside this list.
              <span key={index} className="jini-theme-gallery__swatch" style={{ backgroundColor: color }} />
            ))}
          </span>
        </button>
      ))}
    </div>
  );
}
