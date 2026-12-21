import { useCallback, useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { invoke } from "@tauri-apps/api/core";
import { toast } from "./toast";
import {
  BOYENOTE_SITE,
  type BoyenoteStatus,
  fetchBoyenoteStatus,
} from "./boyenote";

/// Settings card that reports Boyenote state and manages the one-time Bearer
/// token pairing. The token entry stays collapsed until the user starts pairing.
export default function BoyenoteIntegration() {
  const [status, setStatus] = useState<BoyenoteStatus | null>(null);
  const [token, setToken] = useState("");
  const [saving, setSaving] = useState(false);
  const [pairing, setPairing] = useState(false);

  const refresh = useCallback(() => {
    fetchBoyenoteStatus()
      .then(setStatus)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const persist = async (value: string) => {
    setSaving(true);
    try {
      await invoke("boyenote_save_token", { token: value });
      toast.success(value.trim() ? "已配对" : "已取消配对");
      setToken("");
      setPairing(false);
      refresh();
    } catch (reason) {
      toast.error(String(reason));
    } finally {
      setSaving(false);
    }
  };

  const paired = status?.paired === true;
  const installed = status?.installed === true;

  return (
    <section className="form-card">
      <h2>拨叶笔记集成</h2>
      <p className="card-desc">把截图与翻译结果保存为拨叶笔记</p>

      <div className="bn-integration">
        <div className="bn-head">
          <span className={`bn-badge ${paired ? "ok" : "missing"}`}>
            {!installed ? "未安装" : paired ? "已配对" : "未配对"}
          </span>
          {installed ? (
            paired ? (
              <button
                type="button"
                className="bn-pair-btn ghost"
                onClick={() => void persist("")}
                disabled={saving}
              >
                取消配对
              </button>
            ) : (
              <button
                type="button"
                className="bn-pair-btn primary"
                onClick={() => setPairing(true)}
              >
                配对
              </button>
            )
          ) : (
            <button
              type="button"
              className="bn-pair-btn ghost"
              onClick={() => void openUrl(BOYENOTE_SITE)}
            >
              了解拨叶笔记
            </button>
          )}
        </div>

        {pairing && installed && !paired && (
          <div className="bn-pair-panel">
            <p className="bn-pair-hint">
              打开拨叶笔记设置，在剪藏配对信息中复制令牌，粘贴到此处
            </p>
            <input
              type="text"
              className="bn-token-input"
              value={token}
              placeholder="粘贴拨叶令牌"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setToken(event.target.value)}
            />
            <div className="bn-pair-actions">
              <button
                type="button"
                className="bn-pair-btn primary"
                onClick={() => void persist(token)}
                disabled={saving || !token.trim()}
              >
                {saving ? "保存中…" : "保存配对"}
              </button>
              <button
                type="button"
                className="bn-pair-btn ghost"
                onClick={() => {
                  setPairing(false);
                  setToken("");
                }}
                disabled={saving}
              >
                取消
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
