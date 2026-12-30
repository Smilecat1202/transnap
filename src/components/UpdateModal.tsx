import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";

const IS_WINDOWS = navigator.userAgent.includes("Windows");

type Phase = "prompt" | "downloading" | "installing" | "error";

function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  if (mb < 1) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${mb.toFixed(1)} MB`;
}

/**
 * Update dialog shown when a newer release is available. It drives the download
 * with a progress bar, installs the signed package and relaunches the app.
 * Windows restarts itself from the installer; macOS/Linux relaunch explicitly.
 */
export default function UpdateModal({
  update,
  onClose,
}: {
  update: Update;
  onClose: () => void;
}) {
  const [phase, setPhase] = useState<Phase>("prompt");
  const [downloaded, setDownloaded] = useState(0);
  const [total, setTotal] = useState<number | undefined>(undefined);
  const [errorMsg, setErrorMsg] = useState("");

  const busy = phase === "downloading" || phase === "installing";

  // Escape only closes the dialog when no update is in flight.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) handleClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy]);

  const handleClose = () => {
    if (busy) return;
    update.close();
    onClose();
  };

  const startUpdate = async () => {
    setPhase("downloading");
    setDownloaded(0);
    setErrorMsg("");
    try {
      await update.download((event) => {
        if (event.event === "Started") {
          setTotal(event.data.contentLength);
        } else if (event.event === "Progress") {
          setDownloaded((prev) => prev + event.data.chunkLength);
        }
      });
      setPhase("installing");
      await update.install();
      // The Windows installer exits and restarts the app on its own. macOS and
      // Linux keep running the old binary until we relaunch explicitly.
      if (!IS_WINDOWS) {
        await relaunch();
      }
    } catch (reason) {
      setErrorMsg(String(reason));
      setPhase("error");
    }
  };

  const percent =
    total && total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : 0;

  return createPortal(
    <div
      className="bn-modal-mask"
      onClick={() => {
        if (!busy) handleClose();
      }}
    >
      <div
        className="bn-modal update-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="update-title"
        onClick={(event) => event.stopPropagation()}
      >
        <h3 id="update-title">发现新版本</h3>

        <div className="update-versions">
          <span className="update-badge">v{update.version}</span>
          <span className="update-current">当前 v{update.currentVersion}</span>
        </div>

        {update.body ? (
          <div className="update-notes">
            <p className="update-notes-label">更新内容</p>
            <p className="update-notes-body">{update.body}</p>
          </div>
        ) : null}

        {phase === "downloading" || phase === "installing" ? (
          <div className="update-progress">
            <div className="update-progress-bar">
              <div
                className="update-progress-fill"
                style={{ width: `${phase === "installing" ? 100 : percent}%` }}
              />
            </div>
            <p className="update-progress-text">
              {phase === "installing"
                ? "正在安装，完成后将自动重启…"
                : total
                  ? `正在下载 ${formatBytes(downloaded)} / ${formatBytes(total)}（${percent}%）`
                  : `正在下载 ${formatBytes(downloaded)}…`}
            </p>
          </div>
        ) : null}

        {phase === "error" ? <div className="update-error">{errorMsg}</div> : null}

        <div className="bn-pair-actions update-actions">
          {phase === "error" ? (
            <>
              <button
                type="button"
                className="bn-pair-btn ghost"
                onClick={handleClose}
              >
                取消
              </button>
              <button
                type="button"
                className="bn-pair-btn primary"
                onClick={startUpdate}
              >
                重试
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="bn-pair-btn ghost"
                onClick={handleClose}
                disabled={busy}
              >
                稍后再说
              </button>
              <button
                type="button"
                className="bn-pair-btn primary"
                onClick={startUpdate}
                disabled={busy}
              >
                {phase === "installing"
                  ? "安装中…"
                  : phase === "downloading"
                    ? "下载中…"
                    : "立即更新"}
              </button>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
