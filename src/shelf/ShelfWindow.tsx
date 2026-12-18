import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  detailOpacity,
  fisheyeScale,
  isFocused,
  stackOrder,
} from "./fisheye";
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

// First non-empty line, trimmed, used as the compact card title.
function deriveTitle(item: HistoryItem): string {
  if (item.kind === "text") {
    const first = (item.text ?? "")
      .split("\n")
      .map((line) => line.trim())
      .find(Boolean);
    if (first) return first.slice(0, 18);
    return "文本片段";
  }
  const color = colorValueOf(item.text);
  if (color) return color;
  return item.sourceApp ? `${item.sourceApp}截图` : "截图";
}

// One short line beyond the title, shown on the compact card.
function deriveSummary(item: HistoryItem): string {
  if (item.kind === "text") {
    const lines = (item.text ?? "")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const rest = lines.length > 1 ? lines.slice(1).join(" ") : lines[0] ?? "";
    return rest.slice(0, 28);
  }
  if (item.ocrText) {
    return item.ocrText
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .join(" ")
      .slice(0, 28);
  }
  return item.kind === "image" ? "图片内容" : "";
}

function TypeGlyph({ item }: { item: HistoryItem }) {
  const common = {
    width: 16,
    height: 16,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  if (item.kind === "image" && !colorValueOf(item.text)) {
    return (
      <svg {...common}>
        <rect x="3" y="4" width="18" height="16" rx="2" />
        <circle cx="9" cy="10" r="1.6" />
        <path d="m4 18 5-5 4 4 3-3 4 4" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <path d="M7 3h7l4 4v14H7z" />
      <path d="M14 3v4h4M10 12h5M10 16h5" />
    </svg>
  );
}

function ShelfImage({ file, className }: { file: string; className?: string }) {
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
    return <div className="s-detail-loading">加载中…</div>;
  }
  return (
    <img className={className} src={url} alt="截图" loading="lazy" draggable={false} />
  );
}

const FILTERS: { key: ShelfFilter; label: string }[] = [
  { key: "recent", label: "最近" },
  { key: "pinned", label: "收藏" },
];

// Slide-out duration in shelf.css; the click-through re-arm sits just past it.
const REARM_DELAY = 300;

// Geometry of the floating focus panel, kept in sync with shelf.css.
const DETAIL_PANEL_HEIGHT = 236;

interface FocusMeta {
  id: string;
  scale: number;
  top: number;
}

export default function ShelfWindow() {
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [copiedId, setCopiedId] = useState<string>("");
  const [filter, setFilter] = useState<ShelfFilter>("recent");
  const [open, setOpen] = useState(false);
  const [focus, setFocus] = useState<FocusMeta | null>(null);

  const cardRefs = useRef(new Map<string, HTMLDivElement>());
  const listRef = useRef<HTMLDivElement | null>(null);
  const scrollOffsetRef = useRef(0);
  const rafRef = useRef(0);

  const registerCard = useCallback(
    (id: string, element: HTMLDivElement | null) => {
      if (element) {
        cardRefs.current.set(id, element);
      } else {
        cardRefs.current.delete(id);
      }
    },
    [],
  );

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
      setFocus(null);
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

  // Dock-style fisheye. A non-activating transparent window doesn't receive
  // reliable WebView mouse events, so Rust polls the real cursor and emits the
  // viewport-relative Y (null once the pointer leaves). Each frame scales the
  // compact cards and reports the single focus card for the floating panel.
  useEffect(() => {
    // Keep the focus card inside the visible band by translating the whole
    // column with transform. Unlike overflow:auto this never clips the cards'
    // horizontal magnification.
    const keepInView = (focusId: string | null) => {
      const listEl = listRef.current;
      if (!focusId || !listEl) return;
      const card = cardRefs.current.get(focusId);
      if (!card) return;
      const cardRect = card.getBoundingClientRect();
      const listRect = listEl.getBoundingClientRect();
      const keepTop = listRect.top + 6;
      const keepBottom = window.innerHeight - 14;
      let delta = 0;
      if (cardRect.top < keepTop) {
        delta = keepTop - cardRect.top;
      } else if (cardRect.bottom > keepBottom) {
        delta = keepBottom - cardRect.bottom;
      }
      if (delta === 0) return;
      const maxUp = -(listEl.scrollHeight - listEl.clientHeight);
      const next = Math.min(
        0,
        Math.max(maxUp, scrollOffsetRef.current + delta),
      );
      if (next !== scrollOffsetRef.current) {
        scrollOffsetRef.current = next;
        listEl.style.transform = `translateY(${next}px)`;
      }
    };

    const apply = (clientY: number) => {
      let best: FocusMeta | null = null;
      cardRefs.current.forEach((card, id) => {
        const rect = card.getBoundingClientRect();
        const center = rect.top + rect.height / 2;
        const scale = fisheyeScale(Math.abs(center - clientY));
        // Live tracking: no transition so scale stays glued to the pointer.
        card.style.transition = "none";
        card.style.transform = `scale(${scale})`;
        card.style.zIndex = String(stackOrder(scale));
        if (isFocused(scale) && (!best || scale > best.scale)) {
          best = {
            id,
            scale,
            top: rect.top,
          };
        }
      });
      setFocus(best);
      const focusId = (best as FocusMeta | null)?.id ?? null;
      keepInView(focusId);
    };

    const reset = () => {
      cardRefs.current.forEach((card) => {
        // Restore the CSS transition so cards settle back gently.
        card.style.transition = "";
        card.style.transform = "scale(1)";
        card.style.zIndex = "0";
      });
      // Return the column to the top for the next reveal.
      const listEl = listRef.current;
      if (listEl) {
        listEl.style.transform = "";
      }
      scrollOffsetRef.current = 0;
      setFocus(null);
    };

    const pointerPromise = listen<number | null>(
      "shelf://pointer",
      (event) => {
        cancelAnimationFrame(rafRef.current);
        if (event.payload === null) {
          rafRef.current = requestAnimationFrame(reset);
        } else {
          const y = event.payload;
          rafRef.current = requestAnimationFrame(() => apply(y));
        }
      },
    );

    return () => {
      void pointerPromise.then((unlisten) => unlisten());
      cancelAnimationFrame(rafRef.current);
    };
  }, [open]);

  // Reset the column offset whenever the view changes.
  useEffect(() => {
    scrollOffsetRef.current = 0;
    if (listRef.current) {
      listRef.current.style.transform = "";
    }
  }, [filter]);

  const visibleItems = useMemo(
    () =>
      filter === "pinned"
        ? items.filter((item) => item.pinned)
        : items,
    [items, filter],
  );

  const focusItem = useMemo(
    () => (focus ? items.find((item) => item.id === focus.id) ?? null : null),
    [focus, items],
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

  const togglePin = async (
    event: React.MouseEvent,
    item: HistoryItem,
  ) => {
    event.stopPropagation();
    try {
      await invoke("set_item_pinned", { id: item.id, pinned: !item.pinned });
      refresh();
    } catch {
      /* ignore */
    }
  };

  // Clamp the floating panel so it never runs past the viewport top/bottom.
  const detailTop = focus
    ? Math.min(
        Math.max(focus.top, 8),
        window.innerHeight - DETAIL_PANEL_HEIGHT - 8,
      )
    : 0;
  const detailOpacityValue = focus ? detailOpacity(focus.scale) : 0;

  return (
    <div className={`shelf-root ${open ? "is-open" : ""}`}>
      {/* Floating focus panel: anchored to the panel's left edge, grows left.
          Rendered outside .shelf-panel so it isn't clipped by the column. */}
      {focusItem && (
        <div
          className="s-detail-panel"
          style={{ top: detailTop, opacity: detailOpacityValue }}
          aria-hidden={detailOpacityValue < 0.5}
        >
          <div className="s-detail-meta">
            <span className="s-detail-source">
              {focusItem.sourceApp || "未知来源"}
            </span>
            <span>{fullTime(focusItem.createdAt)}</span>
          </div>

          <div className="s-detail-body">
            {focusItem.kind === "image" && focusItem.imageFile ? (
              <ShelfImage
                file={focusItem.imageFile}
                className="s-detail-media"
              />
            ) : colorValueOf(focusItem.text) ? (
              <div className="s-detail-color">
                <i style={{ background: colorValueOf(focusItem.text) ?? "" }} />
                <span className="s-mono">{focusItem.text}</span>
              </div>
            ) : (
              <p className="s-detail-text">
                {focusItem.text ?? focusItem.ocrText ?? ""}
              </p>
            )}
          </div>

          <button
            className="s-fav"
            onClick={(event) => togglePin(event, focusItem)}
            title={focusItem.pinned ? "取消收藏" : "收藏（不过期）"}
            aria-label="收藏"
          >
            {focusItem.pinned ? "★" : "☆"}
          </button>
        </div>
      )}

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

        <div className="shelf-list" ref={listRef}>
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
                  ? "点详情面板上的星标，把常用内容固定在这里"
                  : "截图或复制内容后会自动挂到这里，单击即可复制"}
              </p>
            </div>
          )}

          {visibleItems.map((item) => {
            const isImage = item.kind === "image" && !!item.imageFile;
            return (
              <div
                key={item.id}
                ref={(element) => registerCard(item.id, element)}
                className={`s-card ${isImage ? "is-image" : "is-text"} ${
                  item.pinned ? "is-pinned" : ""
                }`}
                onClick={() => copyItem(item)}
                onDoubleClick={() => removeItem(item.id)}
                title="单击复制 · 双击移除"
              >
                <div className="s-card-head">
                  <span className="s-card-icon">
                    <TypeGlyph item={item} />
                  </span>
                  <span className="s-card-title">{deriveTitle(item)}</span>
                  <span
                    className="s-card-time"
                    title={fullTime(item.createdAt)}
                  >
                    {relativeTime(item.createdAt)}
                  </span>
                </div>

                {deriveSummary(item) && (
                  <div className="s-card-summary">
                    {deriveSummary(item)}
                  </div>
                )}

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
