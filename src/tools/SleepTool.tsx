import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

interface SleepStatus {
  active: boolean;
  mode: string;
  expiresAt: number | null;
  now: number;
}

type Mode = "system" | "display";

const DURATIONS: { value: number; label: string }[] = [
  { value: 5, label: "5 分钟" },
  { value: 15, label: "15 分钟" },
  { value: 30, label: "30 分钟" },
  { value: 60, label: "1 小时" },
  { value: 0, label: "无限" },
];

function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
  const seconds = String(total % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${minutes}:${seconds}` : `${minutes}:${seconds}`;
}

export default function SleepTool() {
  const [mode, setMode] = useState<Mode>("system");
  const [duration, setDuration] = useState(30);
  const [status, setStatus] = useState<SleepStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [, setTick] = useState(0);

  useEffect(() => {
    invoke<SleepStatus>("sleep_status").then(setStatus).catch(() => undefined);
    const timer = setInterval(() => setTick((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, []);

  // Once the countdown reaches zero, refetch so the UI reflects auto-release.
  const remaining =
    status?.active && status.expiresAt ? status.expiresAt - Date.now() : null;
  useEffect(() => {
    if (remaining !== null && remaining <= 0) {
      invoke<SleepStatus>("sleep_status").then(setStatus).catch(() => undefined);
    }
  }, [remaining]);

  const start = async () => {
    setBusy(true);
    try {
      setStatus(
        await invoke<SleepStatus>("prevent_sleep", {
          mode,
          durationMinutes: duration === 0 ? null : duration,
        }),
      );
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    setBusy(true);
    try {
      setStatus(await invoke<SleepStatus>("allow_sleep"));
    } finally {
      setBusy(false);
    }
  };

  const active = status?.active ?? false;
  const configChanged =
    active && status !== null && (status.mode !== mode ||
      (status.expiresAt === null) !== (duration === 0));

  return (
    <div className="tool-body">
      <section className="tool-card">
        <h2>防休眠</h2>

        <div className="option-group">
          <label className="option-label">模式</label>
          <div className="segmented">
            <button
              type="button"
              className={mode === "system" ? "seg active" : "seg"}
              onClick={() => setMode("system")}
            >
              保持系统运行
            </button>
            <button
              type="button"
              className={mode === "display" ? "seg active" : "seg"}
              onClick={() => setMode("display")}
            >
              保持屏幕常亮
            </button>
          </div>
        </div>

        <div className="option-group">
          <label className="option-label">时长</label>
          <div className="segmented sleep-durations">
            {DURATIONS.map((item) => (
              <button
                key={item.value}
                type="button"
                className={duration === item.value ? "seg active" : "seg"}
                onClick={() => setDuration(item.value)}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        <div className={`sleep-state ${active ? "active" : ""}`}>
          <div className="sleep-state-info">
            <span className="sleep-state-title">
              {active ? "防休眠进行中" : "当前允许休眠"}
            </span>
            {active && (
              <span className="sleep-state-meta">
                {mode === "display" || status?.mode === "display"
                  ? "屏幕保持常亮 · "
                  : "系统保持运行 · "}
                {remaining !== null
                  ? `剩余 ${formatRemaining(remaining)}`
                  : "无时间限制"}
              </span>
            )}
          </div>
          <button
            type="button"
            className={active ? "tool-btn" : "tool-btn primary"}
            onClick={active ? stop : start}
            disabled={busy}
          >
            {active ? "关闭" : "开启"}
          </button>
        </div>

        {configChanged && (
          <div className="tool-row sleep-reapply">
            <button type="button" className="tool-btn primary" onClick={start} disabled={busy}>
              应用新设置
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
