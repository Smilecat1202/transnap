import { useEffect, useState } from "react";

interface ShortcutRecorderProps {
  current: string;
  onChange: (shortcut: string) => void;
  disabled?: boolean;
}

const isMac = /mac/i.test(
  typeof navigator !== "undefined"
    ? navigator.platform || navigator.userAgent
    : "",
);

/// Convert an accelerator string into friendly key symbols.
function formatAccelerator(accelerator: string): string {
  const map: Record<string, string> = {
    CommandOrControl: isMac ? "⌘" : "Ctrl",
    Cmd: "⌘",
    Command: "⌘",
    Control: "Ctrl",
    Alt: isMac ? "⌥" : "Alt",
    Shift: "⇧",
    Super: isMac ? "⌘" : "Win",
  };
  return accelerator
    .split("+")
    .map((part) => {
      const key = part.trim();
      if (map[key]) return map[key];
      if (key.startsWith("Key")) return key.slice(3);
      if (key.startsWith("Digit")) return key.slice(5);
      return key;
    })
    .join(isMac ? "" : "+");
}

/// Build an accelerator string from a keyboard event.
function acceleratorFromEvent(event: KeyboardEvent): string | null {
  const parts: string[] = [];
  if (event.metaKey) parts.push("CommandOrControl");
  if (event.ctrlKey && !event.metaKey) parts.push("Control");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");

  const code = event.code;
  // A modifier pressed alone is not a finished shortcut.
  if (!code || parts.length === 0) return null;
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
