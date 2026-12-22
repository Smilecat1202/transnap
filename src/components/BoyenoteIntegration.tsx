import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { openUrl } from "@tauri-apps/plugin-opener";
import { invoke } from "@tauri-apps/api/core";
import { toast } from "./toast";
import {
  BOYENOTE_SITE,
  type BoyenoteFolder,
  type BoyenoteStatus,
  fetchBoyenoteFolders,
  fetchBoyenoteStatus,
} from "./boyenote";
import type { AppSettings } from "../capture/types";

interface TreeNode extends BoyenoteFolder {
  children: TreeNode[];
}

/// Build a parent -> children tree from the flat folder list. "root" and nodes
/// without a known parent start the tree; the rest nest under their parent.
function buildTree(folders: BoyenoteFolder[]): TreeNode[] {
  const map = new Map<string, TreeNode>();
  folders.forEach((folder) => map.set(folder.id, { ...folder, children: [] }));
  const roots: TreeNode[] = [];
  map.forEach((node) => {
    const parent = node.parentId;
    if (node.id === "root" || !parent || !map.has(parent)) {
      roots.push(node);
    } else {
      map.get(parent)?.children.push(node);
    }
  });
  return roots;
}

/// Settings card that reports Boyenote state and manages the one-time Bearer
/// token pairing. The token entry stays collapsed until the user starts pairing.
export default function BoyenoteIntegration() {
  const [status, setStatus] = useState<BoyenoteStatus | null>(null);
  const [token, setToken] = useState("");
  const [saving, setSaving] = useState(false);
  const [pairing, setPairing] = useState(false);
  const [checking, setChecking] = useState(false);
  const [folders, setFolders] = useState<BoyenoteFolder[]>([]);
  const [targetFolder, setTargetFolder] = useState("root");
  const [foldersLoading, setFoldersLoading] = useState(false);
  const [foldersError, setFoldersError] = useState("");
  const [showInfo, setShowInfo] = useState(false);
  const [showFolderPicker, setShowFolderPicker] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  // Re-fetch the vault folder list and the saved destination. Kept separate so
  // the refresh button can recover a partial list returned during startup.
  const loadFolders = useCallback(async () => {
    setFoldersLoading(true);
    try {
      const [result, settings] = await Promise.all([
        fetchBoyenoteFolders(),
        invoke<AppSettings>("get_settings"),
      ]);
      setFolders(result.folders);
      setTargetFolder(settings.boyenoteTargetFolder || "root");
      setFoldersError("");
    } catch (reason) {
      // Not paired yet or the app was still starting; leave the list empty.
      setFoldersError(String(reason));
    } finally {
      setFoldersLoading(false);
    }
  }, []);

  const refresh = useCallback(() => {
    setChecking(true);
    fetchBoyenoteStatus()
      .then((next) => {
        setStatus(next);
        if (next.paired === true && next.running === true) {
          void loadFolders();
        }
      })
      .catch(() => undefined)
      .finally(() => setChecking(false));
  }, [loadFolders]);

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
  const running = status?.running === true;
  const installed = status?.installed === true;

  // Load the vault folder list and the saved destination once paired and running.
  useEffect(() => {
    if (!paired || !running) {
      setFolders([]);
      return;
    }
    void loadFolders();
  }, [paired, running, loadFolders]);

  const handleTargetChange = async (id: string) => {
    setTargetFolder(id);
    try {
      const settings = await invoke<AppSettings>("get_settings");
      const updated: AppSettings = {
        ...settings,
        boyenoteTargetFolder: id === "root" ? null : id,
      };
      await invoke("save_settings", { settings: updated });
      toast.success("已更新保存位置");
    } catch (reason) {
      toast.error(String(reason));
    }
  };

  // Pick from the folder tree modal, then close it.
  const pickNode = async (id: string) => {
    await handleTargetChange(id);
    setShowFolderPicker(false);
  };

  // Close any open modal with Escape instead of forcing a mask click.
  useEffect(() => {
    if (!showInfo && !showFolderPicker) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setShowInfo(false);
        setShowFolderPicker(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showInfo, showFolderPicker]);

  const toggleCollapsed = (id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const tree = useMemo(() => buildTree(folders), [folders]);

  // Display name of the currently saved destination (always visible inline).
  const currentTargetName = useMemo(() => {
    if (targetFolder === "root") return "根目录";
    return folders.find((folder) => folder.id === targetFolder)?.name ?? "根目录";
  }, [targetFolder, folders]);

  const renderTree = (nodes: TreeNode[], depth: number) =>
    nodes.map((node) => {
      const hasChildren = node.children.length > 0;
      const isCollapsed = collapsed.has(node.id);
      const selected = targetFolder === node.id;
      return (
        <div key={node.id}>
          <div
            className={`bn-tree-node${selected ? " selected" : ""}`}
            style={{ paddingLeft: depth * 16 + 6 }}
          >
            {hasChildren ? (
              <button
                type="button"
                className="bn-tree-caret"
                onClick={() => toggleCollapsed(node.id)}
                aria-label={isCollapsed ? "展开文件夹" : "折叠文件夹"}
              >
                {isCollapsed ? "▶" : "▼"}
              </button>
            ) : (
              <span className="bn-tree-caret placeholder" />
            )}
            <button
              type="button"
              className="bn-tree-name"
              onClick={() => void pickNode(node.id)}
            >
              {node.id === "root" ? "根目录" : node.name}
            </button>
          </div>
          {hasChildren && !isCollapsed && renderTree(node.children, depth + 1)}
        </div>
      );
    });

  return (
    <>
    <section className="form-card">
      <div className="bn-title-row">
        <h2>拨叶笔记集成</h2>
        <button
          type="button"
          className="bn-help-btn"
          title="什么是拨叶笔记"
          aria-label="什么是拨叶笔记"
          onClick={() => setShowInfo(true)}
        >
          ?
        </button>
      </div>
      <p className="card-desc">把截图与翻译结果保存为拨叶笔记</p>

      <div className="bn-integration">
        <div className="bn-head">
          <div className="bn-badges">
            <span className={`bn-badge ${running ? "ok" : "missing"}`}>
              {running ? "运行中" : "未运行"}
            </span>
            <span className={`bn-badge ${paired ? "ok" : "missing"}`}>
              {paired ? "已配对" : "未配对"}
            </span>
          </div>
          <div className="bn-actions">
            <button
              type="button"
              className="bn-refresh-btn"
              title="刷新状态"
              onClick={refresh}
              disabled={checking}
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className={checking ? "bn-spin" : undefined}
              >
                <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
                <path d="M21 3v5h-5" />
                <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
                <path d="M8 16H3v5" />
              </svg>
            </button>
            {!running ? (
              <button
                type="button"
                className="bn-download-link"
                onClick={() => void openUrl(BOYENOTE_SITE)}
              >
                去下载拨叶笔记
              </button>
            ) : paired ? (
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
            )}
          </div>
        </div>

        {paired && (
          <div className="bn-target">
            <span className="bn-target-label">保存位置</span>
            <div className="bn-target-current">
              <span className="bn-target-name">{currentTargetName}</span>
              <button
                type="button"
                className="bn-pair-btn ghost"
                onClick={() => setShowFolderPicker(true)}
              >
                选择
              </button>
            </div>
          </div>
        )}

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

    {showInfo &&
      createPortal(
        <div className="bn-modal-mask" onClick={() => setShowInfo(false)}>
          <div className="bn-modal" onClick={(event) => event.stopPropagation()}>
            <h3>什么是拨叶笔记</h3>
            <p className="bn-modal-scroll">
              拨叶笔记是一款本地优先的笔记软件，支持 Markdown
              笔记、图片、录音与网页剪藏，数据保存在你自己的电脑上。配对后，Transnap
              可把截图和翻译结果一键保存为拨叶笔记。
            </p>
            <button
              type="button"
              className="bn-pair-btn primary"
              onClick={() => setShowInfo(false)}
            >
              知道了
            </button>
          </div>
        </div>,
        document.body
      )}

    {showFolderPicker &&
      createPortal(
        <div
          className="bn-modal-mask"
          onClick={() => setShowFolderPicker(false)}
        >
          <div
            className="bn-modal bn-folder-modal"
            onClick={(event) => event.stopPropagation()}
          >
            <h3>选择保存位置</h3>
            <div className="bn-folder-tree">
              {foldersLoading ? (
                <span className="bn-tree-loading">加载中…</span>
              ) : foldersError ? (
                <span className="bn-tree-loading">加载失败：{foldersError}</span>
              ) : (
                renderTree(tree, 0)
              )}
            </div>
          </div>
        </div>,
        document.body
      )}
  </>
);
}
