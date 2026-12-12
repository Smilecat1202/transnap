export const isMac = /mac/i.test(
  typeof navigator !== "undefined"
    ? navigator.platform || navigator.userAgent
    : "",
);

const MODIFIER_MAP: Record<string, string> = {
  CommandOrControl: isMac ? "⌘" : "Ctrl",
  Cmd: "⌘",
  Command: "⌘",
  Control: isMac ? "⌃" : "Ctrl",
  Alt: isMac ? "⌥" : "Alt",
  Option: isMac ? "⌥" : "Alt",
  Shift: isMac ? "⇧" : "Shift",
  Super: isMac ? "⌘" : "Win",
};

const KEY_MAP: Record<string, string> = {
  Space: isMac ? "空格" : "Space",
  Enter: isMac ? "回车" : "Enter",
  Escape: isMac ? "esc" : "Esc",
  Tab: isMac ? "tab" : "Tab",
  Backspace: isMac ? "delete" : "Backspace",
  Delete: isMac ? "fn⌫" : "Del",
};

/// Convert an accelerator string into friendly key symbols.
export function formatAccelerator(accelerator: string): string {
  return accelerator
    .split("+")
    .map((part) => {
      const key = part.trim();
      if (MODIFIER_MAP[key]) return MODIFIER_MAP[key];
      if (KEY_MAP[key]) return KEY_MAP[key];
      if (key.startsWith("Key")) return key.slice(3);
      if (key.startsWith("Digit")) return key.slice(5);
      if (key.startsWith("Arrow")) return key.slice(5);
      return key;
    })
    .join(isMac ? "" : "+");
}
