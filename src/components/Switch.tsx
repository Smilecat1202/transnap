import "./Switch.css";

interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  id?: string;
  ariaLabel?: string;
}

/**
 * Single native macOS-style toggle used across every window. Renders a real
 * button with role="switch" so it is keyboard-operable and announced correctly
 * by assistive technology.
 */
export default function Switch({
  checked,
  onChange,
  disabled = false,
  id,
  ariaLabel,
}: SwitchProps) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      className={`tn-switch${checked ? " is-on" : ""}`}
      onClick={() => {
        if (!disabled) {
          onChange(!checked);
        }
      }}
    >
      <span className="tn-switch-knob" />
    </button>
  );
}
