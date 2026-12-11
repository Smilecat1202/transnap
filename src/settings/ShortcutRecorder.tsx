import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

interface ShortcutRecorderProps {
  current: string;
  onChange: (shortcut: string) => void;
}

const isMac =
  typeof navigator !== "undefined" && /mac/i.test(navigator.platform);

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
  let key = "";
  if (code.startsWith("Key")) key = code;
  else if (code.startsWith("Digit")) key = code;
  else if (code.startsWith("Arrow")) key = code;
  else if (/^F\d{1,2}$/.test(code)) key = code;
  else key = code;

  // A modifier pressed alone is not a valid finished shortcut.
  if (!key || parts.length === 0) return null;
  parts.push(key);
  return parts.join("+");
}

export default function ShortcutRecorder({
  current,
  onChange,
}: ShortcutRecorderProps) {
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!recording) return;

    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      if (event.key === "Escape") {
        setRecording(false);
        return;
      }
      const accelerator = acceleratorFromEvent(event);
      if (!accelerator) return;

      invoke("update_shortcut", { shortcut: accelerator })
        .then(() => {
          onChange(accelerator);
          setError("");
          setRecording(false);
        })
        .catch((problem) => {
          setError(String(problem));
        });
    };

    window.addEventListener("keydown", onKeyDown, true);
    return window.removeEventListener("keydown", onKeyDown, true);
  }, [recording, onChange]);

  return (
    <div className="shortcut-recorder">
      <button
        type="button"
        className={recording ? "shortcut-box recording" : "shortcut-box"}
        onClick={() => {
          setError("");
          setRecording((value) => !value);
        }}
      >
        {recording ? "请按下快捷键…" : formatAccelerator(current)}
      </button>
      <div className="shortcut-hint">
        {error ? <span className="shortcut-error">{error}</span> : "点击后按下组合键，Esc 取消"}
      </div>
    </div>
  );
}
