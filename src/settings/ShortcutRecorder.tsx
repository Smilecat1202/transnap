import { useEffect, useState } from "react";
import { formatAccelerator } from "../tools/accelerator";

interface ShortcutRecorderProps {
  current: string;
  onChange: (shortcut: string) => void;
  disabled?: boolean;
}

/// Physical key codes that are themselves modifiers; their own keydown event
/// must never be treated as the finished shortcut's main key.
const MODIFIER_CODES = new Set([
  "ShiftLeft",
  "ShiftRight",
  "MetaLeft",
  "MetaRight",
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "OSLeft",
  "OSRight",
]);

/// Build an accelerator string from a keyboard event.
function acceleratorFromEvent(event: KeyboardEvent): string | null {
  const code = event.code;
  // Wait for a real main key: a modifier pressed on its own is not finished.
  if (!code || MODIFIER_CODES.has(code)) return null;

  const parts: string[] = [];
  if (event.metaKey) parts.push("CommandOrControl");
  if (event.ctrlKey && !event.metaKey) parts.push("Control");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");

  // At least one modifier is required for a global shortcut.
  if (parts.length === 0) return null;
  parts.push(code);
  return parts.join("+");
}

export default function ShortcutRecorder({
  current,
  onChange,
  disabled = false,
}: ShortcutRecorderProps) {
  const [recording, setRecording] = useState(false);

  // Stop listening immediately if the recorder becomes disabled mid-session.
  useEffect(() => {
    if (disabled) setRecording(false);
  }, [disabled]);

  useEffect(() => {
    if (!recording || disabled) return;

    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      if (event.key === "Escape") {
        setRecording(false);
        return;
      }
      const accelerator = acceleratorFromEvent(event);
      if (!accelerator) return;
      onChange(accelerator);
      setRecording(false);
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [recording, onChange, disabled]);

  return (
    <div
      className={
        disabled ? "shortcut-recorder disabled" : "shortcut-recorder"
      }
    >
      <button
        type="button"
        disabled={disabled}
        className={recording ? "shortcut-box recording" : "shortcut-box"}
        onClick={() => {
          if (disabled) return;
          setRecording((value) => !value);
        }}
      >
        {recording ? "请按下快捷键…" : formatAccelerator(current)}
      </button>
      <div className="shortcut-hint">
        {disabled ? "启用纯文本粘贴后可设置" : "点击后按下组合键，Esc 取消"}
      </div>
    </div>
  );
}
