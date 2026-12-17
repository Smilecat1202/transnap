import { useCallback, useEffect, useMemo, useState } from "react";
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

type KindFilter = "all" | "image" | "text";

// A standalone hex color value gets a real color swatch instead of plain text.
const HEX_COLOR =
  /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

function colorValueOf(text: string | null): string | null {
  if (!text) return null;
  const value = text.trim();
  return HEX_COLOR.test(value) ? value : null;
}

function relativeTime(timestamp: number): string {
  const seconds = Math.floor((Date.now() - timestamp) / 1000);
  if (seconds < 60) return "刚刚";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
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
    return <div className="s-thumb-img s-thumb-loading">加载中…</div>;
  }
  return (
    <img
      className="s-thumb-img"
      src={url}
      alt="截图"
      loading="lazy"
      draggable={false}
    />
  );
}

const FILTERS: { key: KindFilter; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "image", label: "图片" },
  { key: "text", label: "文本" },
];

export default function ShelfWindow() {
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [copiedId, setCopiedId] = useState<string>("");
  const [filter, setFilter] = useState<KindFilter>("all");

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

  const visibleItems = useMemo(
    () =>
      filter === "all"
        ? items
        : items.filter((item) => item.kind === filter),
    [items, filter],
  );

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
      window.setTimeout(() => setCopiedId(""), 1100);
    } catch {
      // A backend clipboard write can still fail; clicking the card retries.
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
        <button
          className="shelf-hide"
          onClick={hideShelf}
          title="隐藏"
          aria-label="隐藏置物架"
        >
          ×
        </button>
      </header>

      <div className="shelf-filters" role="tablist" aria-label="内容类型">
        {FILTERS.map((entry) => (
          <button
            key={entry.key}
            role="tab"
            aria-selected={filter === entry.key}
            className={filter === entry.key ? "active" : ""}
            onClick={() => setFilter(entry.key)}
          >
            {entry.label}
          </button>
        ))}
      </div>

      <div className="shelf-list">
        {visibleItems.length === 0 && (
          <div className="shelf-empty">
            <div className="shelf-empty-glyph">✦</div>
            <p className="shelf-empty-title">
              {items.length === 0 ? "还没有内容" : "这里没有匹配项"}
            </p>
            <p className="shelf-empty-desc">
              截图或复制内容后会自动挂到这里，单击即可复制
            </p>
          </div>
        )}

        {visibleItems.map((item) => {
          const color = colorValueOf(item.text);
          const isImage = item.kind === "image" && !!item.imageFile;
          return (
            <div
              key={item.id}
              className={`s-card ${isImage ? "s-image-card" : "s-text-card"} ${
                item.pinned ? "is-pinned" : ""
              }`}
              onClick={() => copyItem(item)}
              onDoubleClick={() => removeItem(item.id)}
              title="单击复制 · 双击移除"
            >
              {isImage ? (
                <div className="s-thumb">
                  <ShelfImage file={item.imageFile as string} />
                  <button
                    className="s-fav s-fav-float"
                    onClick={(event) => togglePin(event, item)}
                    title={item.pinned ? "取消收藏" : "收藏（不过期）"}
                    aria-label="收藏"
                  >
                    {item.pinned ? "★" : "☆"}
                  </button>
                </div>
              ) : (
                <>
                  <div className="s-text-top">
                    {color ? (
                      <span className="s-color-chip">
                        <i style={{ background: color }} />
                        <span className="s-mono">{color}</span>
                      </span>
                    ) : (
                      <span className="s-kind-badge">文本</span>
                    )}
                    <button
                      className="s-fav"
                      onClick={(event) => togglePin(event, item)}
                      title={item.pinned ? "取消收藏" : "收藏（不过期）"}
                      aria-label="收藏"
                    >
                      {item.pinned ? "★" : "☆"}
                    </button>
                  </div>
                  {!color && (
                    <div className="s-text-body">
                      {item.text ?? item.ocrText ?? ""}
                    </div>
                  )}
                </>
              )}

              <div className="s-card-foot">
                <span className="s-foot-time">
                  {relativeTime(item.createdAt)}
                  {item.sourceApp ? ` · ${item.sourceApp}` : ""}
                </span>
              </div>

              {copiedId === item.id && (
                <span className="s-copied-pill">✓ 已复制</span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
