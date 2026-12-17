import { useCallback, useEffect, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import "./shelf.css";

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

function relativeTime(timestamp: number): string {
  const seconds = Math.floor((Date.now() - timestamp) / 1000);
  if (seconds < 60) return "刚刚";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  return `${days} 天前`;
}

function ShelfImage({ file }: { file: string }) {
  const [url, setUrl] = useState<string>("");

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

  if (!url) {
    return <div className="shelf-card-thumb placeholder">加载中…</div>;
  }
  return <img className="shelf-card-thumb" src={url} alt="截图" />;
}

export default function ShelfWindow() {
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [copiedId, setCopiedId] = useState<string>("");

  const refresh = useCallback(() => {
    // Shelf shows every pinned item plus only recent items; the history window
    // owns the full searchable list.
    invoke<HistoryItem[]>("list_shelf_items")
      .then(setItems)
      .catch(() => {});
  }, []);

  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 2000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const copyItem = async (item: HistoryItem) => {
    try {
      if (item.kind === "text" && item.text) {
        await invoke("copy_text_to_clipboard", { text: item.text });
      } else if (item.imageFile) {
        const path = await invoke<string>("image_path", {
          file: item.imageFile,
        });
        const buffer = await (await fetch(convertFileSrc(path))).arrayBuffer();
        // Copy through the Rust backend for reliable image clipboard writes.
        await invoke("copy_png_to_clipboard", {
          png: Array.from(new Uint8Array(buffer)),
        });
      }
      setCopiedId(item.id);
      window.setTimeout(() => setCopiedId(""), 1200);
    } catch {
      // A backend clipboard write can still fail; clicking the card again
      // retries the copy.
    }
  };

  const removeItem = async (id: string) => {
    try {
      await invoke("delete_item", { id });
      refresh();
    } catch {
      /* ignore */
    }
  };

  const togglePin = async (event: React.MouseEvent, item: HistoryItem) => {
    event.stopPropagation();
    try {
      await invoke("set_item_pinned", { id: item.id, pinned: !item.pinned });
      refresh();
    } catch {
      /* ignore */
    }
  };

  const hideShelf = () => {
    invoke("set_window_visible_native", { label: "shelf", visible: false });
  };

  return (
    <div className="shelf-root">
      <header className="shelf-header" data-tauri-drag-region>
        <span className="shelf-title">置物架</span>
        <button className="shelf-hide" onClick={hideShelf} title="隐藏">
          ×
        </button>
      </header>

      <div className="shelf-list">
        {items.length === 0 && (
          <div className="shelf-empty">
            截图后会自动挂到这里
            <br />
            单击复制，双击移除
          </div>
        )}

        {items.map((item) => (
          <div
            key={item.id}
            className="shelf-card"
            onClick={() => copyItem(item)}
            onDoubleClick={() => removeItem(item.id)}
            title="单击复制 · 双击移除"
          >
            {item.kind === "image" && item.imageFile ? (
              <ShelfImage file={item.imageFile} />
            ) : (
              <div className="shelf-card-text">
                {item.text ?? item.ocrText ?? ""}
              </div>
            )}

            <div className="shelf-card-meta">
              <span className="shelf-card-time">
                {relativeTime(item.createdAt)}
                {item.sourceApp ? ` · ${item.sourceApp}` : ""}
              </span>
              <button
                className={`shelf-pin ${item.pinned ? "active" : ""}`}
                onClick={(event) => togglePin(event, item)}
                title={item.pinned ? "取消收藏" : "收藏（不过期）"}
              >
                {item.pinned ? "★" : "☆"}
              </button>
            </div>

            {copiedId === item.id && (
              <div className="shelf-copied">已复制</div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
