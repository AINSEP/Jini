import { Icon } from './Icon.js';

interface SpinnerProps {
  size?: number;
  label?: string;
}

export function Spinner({ size = 14, label }: SpinnerProps) {
  return (
    <span className="jini-loading-spinner" role="status" aria-live="polite">
      <Icon name="spinner" size={size} />
      {label ? <span className="jini-loading-spinner-label">{label}</span> : null}
    </span>
  );
}

/**
 * Centered overlay used while bootstrap data loads. Sits inside a flex/grid
 * parent and grows with it.
 */
export function CenteredLoader({ label }: { label?: string }) {
  return (
    <div className="jini-centered-loader">
      <Spinner size={20} />
      {label ? <span className="jini-centered-loader-label">{label}</span> : null}
    </div>
  );
}
