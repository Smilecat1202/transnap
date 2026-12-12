// Lightweight imperative toast notifications.
// Usage: import { toast } from "../components/toast"; toast.error("保存失败");
// Pure DOM, no React provider required, so it works inside any window.
import "./toast.css";

export type ToastKind = "success" | "error" | "info";

interface ToastRecord {
  el: HTMLDivElement;
  timer: number;
}

const DURATION: Record<ToastKind, number> = {
  success: 1800,
  info: 1800,
  error: 3400,
};

const ICONS: Record<ToastKind, string> = {
  success:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>',
  error:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/></svg>',
  info:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>',
};

let container: HTMLDivElement | null = null;
const active = new Map<string, ToastRecord>();

function ensureContainer(): HTMLDivElement {
  if (container && document.body.contains(container)) return container;
  container = document.createElement("div");
  container.className = "toast-container";
  container.setAttribute("aria-live", "polite");
  document.body.appendChild(container);
  return container;
}

function dismiss(key: string) {
  const rec = active.get(key);
  if (!rec) return;
  active.delete(key);
  window.clearTimeout(rec.timer);
  rec.el.classList.add("toast-leave");
  rec.el.addEventListener("animationend", () => rec.el.remove(), { once: true });
  // Safety net in case the animation event is missed.
  window.setTimeout(() => rec.el.remove(), 320);
}

function show(kind: ToastKind, message: string, key?: string) {
  const root = ensureContainer();
  const id = key ?? `${kind}:${message}`;

  // Same message already visible: just reset its timer instead of stacking.
  const existing = active.get(id);
  if (existing) {
    window.clearTimeout(existing.timer);
    existing.timer = window.setTimeout(() => dismiss(id), DURATION[kind]);
    return;
  }

  const el = document.createElement("div");
  el.className = `toast toast-${kind}`;
  const msg = document.createElement("span");
  msg.className = "toast-msg";
  msg.textContent = message;
  const icon = document.createElement("span");
  icon.className = "toast-icon";
  icon.innerHTML = ICONS[kind];
  el.append(icon, msg);
  root.prepend(el);

  const rec: ToastRecord = {
    el,
    timer: window.setTimeout(() => dismiss(id), DURATION[kind]),
  };
  active.set(id, rec);
}

export const toast = {
  success: (message: string, key?: string) => show("success", message, key),
  error: (message: string, key?: string) => show("error", message, key),
  info: (message: string, key?: string) => show("info", message, key),
};
