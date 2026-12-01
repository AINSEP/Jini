// Flat toggleable-chip field: every choice is visible at once and a
// selection takes one tap instead of opening a dropdown first — a
// multi-select field. Origin:
// `OnboardingChipField` in `EntryShell.tsx` (OD), verbatim
// structural port — label/options come entirely from props, so there was
// nothing product-specific to strip. See `070311a07^:packages/ui/source-map.md` (section "bucket-A flat atoms").

export interface OnboardingChipFieldOption {
  value: string;
  label: string;
}

export interface OnboardingChipFieldProps {
  label: string;
  options: OnboardingChipFieldOption[];
  value: string[];
  onChange: (value: string[]) => void;
  multiple: true;
  className?: string;
}

export function OnboardingChipField(props: OnboardingChipFieldProps) {
  const { label, options, className } = props;
  const selected = props.value;

  return (
    <div className={['onboarding-chip-field', className].filter(Boolean).join(' ')}>
      <span className="onboarding-chip-field__label">{label}</span>
      <div className="onboarding-chip-field__chips">
        {options.map((option) => {
          const active = selected.includes(option.value);
          return (
            <button
              type="button"
              key={option.value}
              className={`onboarding-chip${active ? ' is-selected' : ''}`}
              aria-pressed={active}
              onClick={() => {
                props.onChange(
                  active
                    ? props.value.filter((value) => value !== option.value)
                    : [...props.value, option.value],
                );
              }}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
