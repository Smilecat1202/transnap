import { useCallback, useEffect, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { toast } from "../components/toast";
import { renderTextToPng } from "../components/textPin";
import "./history.css";

interface HistoryItem {
  id: string;
  kind: "text" | "image";
  createdAt: number;
  sourceApp: string | null;
  text: string | null;
  ocrText: string | null;
  imageFile: string | null;
  pinned: boolean;
}

type Filter = "all" | "text" | "image";

function relativeTime(timestamp: number): string {
  const seconds = Math.floor((Date.now() - timestamp) / 1000);
  if (seconds < 60) return "刚刚";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

function ResultThumb({ file }: { file: string }) {
  const [url, setUrl] = useState("");

  useEffect(() => {
    let cancelled = false;
    invoke<string>("image_path", { file })
      .then((path) => {
        if (!cancelled) setUrl(convertFileSrc(path));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [file]);

  if (!url) return <div className="history-thumb placeholder">加载中…</div>;
  return <img className="history-thumb" src={url} alt="截图" />;
}

/// Logical (CSS point) dimensions of an image file, accounting for HiDPI.
function loadImageSize(url: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      const dpr = window.devicePixelRatio || 1;
      resolve({
        width: image.naturalWidth / dpr,
        height: image.naturalHeight / dpr,
      });
    };
    image.onerror = reject;
    image.src = url;
  });
}

/// Centre a pin on the currently available screen area.
function centerPosition(width: number, height: number): { x: number; y: number } {
  const screen = window.screen as Screen & {
    availLeft?: number;
    availTop?: number;
  };
  return {
    x: (screen.availLeft ?? 0) + (screen.availWidth - width) / 2,
    y: (screen.availTop ?? 0) + (screen.availHeight - height) / 2,
  };
}

export default function HistoryWindow() {
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [results, setResults] = useState<HistoryItem[]>([]);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Debounce the search term so typing does not hit the backend on every key.
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query), 280);
    return () => clearTimeout(timer);
  }, [query]);

  const runSearch = useCallback(() => {
    invoke<HistoryItem[]>("search_items", {
      query: debouncedQuery,
      kind: filter,
    })
      .then(setResults)
      .catch((error) => toast.error(`加载失败：${String(error)}`));
  }, [debouncedQuery, filter]);

  useEffect(() => {
    runSearch();
  }, [runSearch]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") void getCurrentWindow().hide();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // The window is reused rather than recreated, so refresh on every focus to
  // surface items added while it was hidden.
  useEffect(() => {
    const unlistenPromise = getCurrentWindow().onFocusChanged(
      ({ payload: focused }) => {
        if (focused) runSearch();
      },
    );
    return () => {
      void unlistenPromise.then((unlisten) => unlisten());
    };
  }, [runSearch]);

  // Auto-cancel an armed delete confirmation after a short window.
  useEffect(() => {
    if (!confirmDeleteId) return;
    const timer = setTimeout(() => setConfirmDeleteId(null), 3000);
    return () => clearTimeout(timer);
  }, [confirmDeleteId]);

  const copyItem = async (item: HistoryItem) => {
    try {
      if (item.kind === "text" && item.text) {
        await invoke("copy_text_to_clipboard", { text: item.text });
      } else if (item.imageFile) {
        const path = await invoke<string>("image_path", { file: item.imageFile });
        const buffer = await (await fetch(convertFileSrc(path))).arrayBuffer();
        // Copy through the Rust backend for reliable image clipboard writes.
        await invoke("copy_png_to_clipboard", {
          png: Array.from(new Uint8Array(buffer)),
        });
      }
      toast.success("已复制");
    } catch {
      toast.error("复制失败，请重试");
    }
  };

  const togglePin = async (item: HistoryItem) => {
    try {
      await invoke("set_item_pinned", { id: item.id, pinned: !item.pinned });
      toast.success(item.pinned ? "已取消置顶" : "已置顶");
      runSearch();
    } catch {
      toast.error("操作失败");
    }
  };

  const pinItem = async (item: HistoryItem) => {
    try {
      if (item.kind === "text" && item.text) {
        const rendered = await renderTextToPng(item.text);
        const { x, y } = centerPosition(rendered.width, rendered.height);
        await invoke("pin_capture", {
          png: Array.from(rendered.png),
          x,
          y,
          width: rendered.width,
          height: rendered.height,
        });
      } else if (item.imageFile) {
        const path = await invoke<string>("image_path", { file: item.imageFile });
        const url = convertFileSrc(path);
        const buffer = await (await fetch(url)).arrayBuffer();
        const { width, height } = await loadImageSize(url);
        const { x, y } = centerPosition(width, height);
        await invoke("pin_capture", {
          png: Array.from(new Uint8Array(buffer)),
          x,
          y,
          width,
          height,
        });
      }
      toast.success("已贴图");
    } catch {
      toast.error("贴图失败，请重试");
    }
  };

  const handleDelete = async (item: HistoryItem) => {
    if (confirmDeleteId !== item.id) {
      setConfirmDeleteId(item.id);
      return;
    }
    try {
      await invoke("delete_item", { id: item.id });
      setConfirmDeleteId(null);
      toast.success("已删除");
      runSearch();
    } catch {
      toast.error("删除失败");
    }
  };

  const filters: { value: Filter; label: string }[] = [
    { value: "all", label: "全部" },
    { value: "text", label: "文本" },
    { value: "image", label: "图片" },
  ];

  const isFirstRunEmpty =
    results.length === 0 && debouncedQuery === "" && filter === "all";

  return (
    <div className="history-root">
      <div
        className="history-searchbar"
        data-tauri-drag-region
        onMouseDown={(event) => {
          if (event.target === event.currentTarget)
            void getCurrentWindow().startDragging();
        }}
      >
        <input
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索复制过的文本和图片文字…"
        />
      </div>

      <div className="history-filters">
        {filters.map((item) => (
          <button
            key={item.value}
            className={filter === item.value ? "active" : ""}
            onClick={() => setFilter(item.value)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="history-list">
        {isFirstRunEmpty ? (
          <div className="history-empty history-empty-firstrun">
            <p className="empty-title">还没有剪贴板历史</p>
            <p className="empty-desc">
              在设置中开启「自动保存剪贴板历史」后，复制的内容会汇总在这里。
            </p>
          </div>
        ) : results.length === 0 ? (
          <div className="history-empty">没有匹配的内容</div>
        ) : null}

        {results.map((item) => (
          <div
            key={item.id}
            className="history-item"
            onClick={() => copyItem(item)}
            title="单击复制"
          >
            <div className="item-header">
              <span className="item-kind">
                {item.kind === "image" ? "图片" : "文本"}
              </span>
              {item.sourceApp && (
                <span className="item-source">{item.sourceApp}</span>
              )}
            </div>

            {item.kind === "image" && item.imageFile ? (
              <ResultThumb file={item.imageFile} />
            ) : (
              <div className="item-body">
                {item.text ?? item.ocrText ?? ""}
              </div>
            )}

            <div className="item-footer">
              <span>{relativeTime(item.createdAt)}</span>
              {item.pinned && <span className="history-star">★</span>}
            </div>

            <div className="item-actions">
              <button
                type="button"
                className="item-action-btn"
                title="贴图到屏幕"
                onClick={(event) => {
                  event.stopPropagation();
                  void pinItem(item);
                }}
              >
                贴图
              </button>
              <button
                type="button"
                className="item-action-btn"
                title={item.pinned ? "取消置顶" : "置顶"}
                onClick={(event) => {
                  event.stopPropagation();
                  void togglePin(item);
                }}
              >
                {item.pinned ? "已置顶" : "置顶"}
              </button>
              <button
                type="button"
                className={
                  confirmDeleteId === item.id
                    ? "item-action-btn danger confirm"
                    : "item-action-btn danger"
                }
                title={confirmDeleteId === item.id ? "再次点击确认" : "删除"}
                onClick={(event) => {
                  event.stopPropagation();
                  void handleDelete(item);
                }}
              >
                {confirmDeleteId === item.id ? "确认删除" : "删除"}
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
