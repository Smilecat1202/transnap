import { useCallback, useEffect, useMemo, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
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

// The shelf is organized by how the user keeps content, not by media type:
// "recent" is the time-ordered working list, "pinned" only shows favorites.
type ShelfFilter = "recent" | "pinned";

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

function fullTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString();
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
    return <div className="s-preview-media s-preview-loading">加载中…</div>;
  }
  return (
    <img
      className="s-preview-media"
      src={url}
      alt="截图"
      loading="lazy"
      draggable={false}
    />
  );
}

const FILTERS: { key: ShelfFilter; label: string }[] = [
  { key: "recent", label: "最近" },
  { key: "pinned", label: "收藏" },
];

// Slide-out duration in shelf.css; the click-through re-arm sits just past it.
const REARM_DELAY = 300;

export default function ShelfWindow() {
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [copiedId, setCopiedId] = useState<string>("");
  const [filter, setFilter] = useState<ShelfFilter>("recent");
  const [open, setOpen] = useState(false);

  const refresh = useCallback(() => {
    // Shelf shows every pinned item plus only recent items; the history window
    // owns the full searchable list.
    invoke<HistoryItem[]>("list_shelf_items")
      .then(setItems)
      .catch(() => {});
  }, []);

  // The panel's visibility is driven by native events from the Rust orchestrator.
  useEffect(() => {
    const openPromise = listen("shelf://open", () => {
      setOpen(true);
    });
    const closePromise = listen("shelf://close", () => {
      setOpen(false);
      // Re-arm click-through only once the panel has slid fully off-screen.
      window.setTimeout(
        () => invoke("shelf_set_ignore", { ignore: true }),
        REARM_DELAY,
      );
    });
    return () => {
      void openPromise.then((unlisten) => unlisten());
      void closePromise.then((unlisten) => unlisten());
    };
  }, []);

  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 2000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const visibleItems = useMemo(
    () =>
      filter === "pinned"
        ? items.filter((item) => item.pinned)
        : items,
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

  return (
    <div className={`shelf-root ${open ? "is-open" : ""}`}>
      <div className="shelf-panel">
        <header className="shelf-header" data-tauri-drag-region>
          <span className="shelf-title">置物架</span>
        </header>

        <div className="shelf-filters" role="tablist" aria-label="内容视图">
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
                {filter === "pinned"
                  ? "还没有收藏"
                  : items.length === 0
                    ? "还没有内容"
                    : "这里没有匹配项"}
              </p>
              <p className="shelf-empty-desc">
                {filter === "pinned"
                  ? "点卡片上的星标，把常用内容固定在这里"
                  : "截图或复制内容后会自动挂到这里，单击即可复制"}
              </p>
            </div>
          )}

          {visibleItems.map((item) => {
            const color = colorValueOf(item.text);
            const isImage = item.kind === "image" && !!item.imageFile;
            return (
              <div
                key={item.id}
                className={`s-card ${isImage ? "is-image" : "is-text"} ${
                  item.pinned ? "is-pinned" : ""
                }`}
                onClick={() => copyItem(item)}
                onDoubleClick={() => removeItem(item.id)}
                title="单击复制 · 双击移除"
              >
                <div className="s-card-meta">
                  <span className="s-meta-source">
                    {item.sourceApp || "未知来源"}
                  </span>
                  <span
                    className="s-meta-time"
                    title={fullTime(item.createdAt)}
                  >
                    {relativeTime(item.createdAt)}
                  </span>
                </div>

                <div className="s-preview">
                  {isImage ? (
                    <ShelfImage file={item.imageFile as string} />
                  ) : color ? (
                    <div className="s-preview-color">
                      <i style={{ background: color }} />
                      <span className="s-mono">{color}</span>
                    </div>
                  ) : (
                    <div className="s-preview-text">
                      {item.text ?? item.ocrText ?? ""}
                    </div>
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

                {copiedId === item.id && (
                  <span className="s-copied-pill">✓ 已复制</span>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
