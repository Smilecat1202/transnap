import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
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
    width: 15,
    height: 15,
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
    return <div className="s-media-loading">加载中…</div>;
  }
  return (
    <img
      className={className}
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

// Geometry of the in-place expand layer. It is anchored to the card's right
// edge and grows left, so it never runs past the window's physical edge.
// Right edge follows the 220px card (R≈423); 330 keeps the left edge at ≈93,
// i.e. 13px inside the panel (L=80), so it never overflows or hugs the corner.
const EXPAND_WIDTH = 330;
const EXPAND_HEIGHT = 268;
const VIEW_MARGIN = 8;

interface FocusState {
  id: string;
  expandTop: number;
}

export default function ShelfWindow() {
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [copiedId, setCopiedId] = useState<string>("");
  const [filter, setFilter] = useState<ShelfFilter>("recent");
  const [open, setOpen] = useState(false);
  const [focus, setFocus] = useState<FocusState | null>(null);

  const cardRefs = useRef(new Map<string, HTMLDivElement>());
  const listRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef(0);
  const tickingRef = useRef(false);
  const pointerYRef = useRef<number | null>(null);
  const focusRef = useRef<FocusState | null>(null);
  const visibleRef = useRef<HistoryItem[]>([]);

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
      focusRef.current = null;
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

  useEffect(() => {
    visibleRef.current = visibleItems;
  }, [visibleItems]);

  // Resolve the single focus card under the pointer from stable layout offsets
  // (offsetTop + native scrollTop), not from elementFromPoint: the expand layer
  // otherwise covers the pointer and keeps re-selecting the already-focus card.
  // Scrolling is left entirely to the user; the rAF loop then re-resolves focus
  // against the new scrollTop, so the hovered card follows the wheel naturally.
  const computeFocus = useCallback(() => {
    const clientY = pointerYRef.current;
    if (clientY == null) return;
    const listEl = listRef.current;
    if (!listEl) return;
    const listTop = listEl.getBoundingClientRect().top;
    const contentY = clientY - listTop + listEl.scrollTop;

    let targetId: string | null = null;
    for (const item of visibleRef.current) {
      const el = cardRefs.current.get(item.id);
      if (!el) continue;
      if (contentY >= el.offsetTop && contentY < el.offsetTop + el.offsetHeight) {
        targetId = item.id;
        break;
      }
    }
    if (!targetId) {
      let best = Infinity;
      for (const item of visibleRef.current) {
        const el = cardRefs.current.get(item.id);
        if (!el) continue;
        const d = Math.abs(el.offsetTop + el.offsetHeight / 2 - contentY);
        if (d < best) {
          best = d;
          targetId = item.id;
        }
      }
    }
    if (!targetId) return;
    const cardEl = cardRefs.current.get(targetId);
    if (!cardEl) return;
    const rect = cardEl.getBoundingClientRect();
    const lower = VIEW_MARGIN - rect.top;
    const upper = window.innerHeight - VIEW_MARGIN - EXPAND_HEIGHT - rect.top;
    const expandTop = Math.max(lower, Math.min(0, upper));
    const prev = focusRef.current;
    if (
      !prev ||
      prev.id !== targetId ||
      Math.abs(prev.expandTop - expandTop) > 0.5
    ) {
      const next = { id: targetId, expandTop };
      focusRef.current = next;
      setFocus(next);
    }
  }, []);

  const resetColumn = useCallback(() => {
    tickingRef.current = false;
    focusRef.current = null;
    setFocus(null);
    if (listRef.current) {
      listRef.current.scrollTop = 0;
    }
  }, []);

  // A non-activating transparent window doesn't receive reliable WebView mouse
  // events, so Rust polls the real cursor and emits the viewport-relative Y
  // (null once the pointer leaves). The focus card expands in place.
  useEffect(() => {
    const tick = () => {
      if (pointerYRef.current == null) {
        tickingRef.current = false;
        resetColumn();
        return;
      }
      computeFocus();
      rafRef.current = requestAnimationFrame(tick);
    };

    // Never cancel an in-flight frame: pointer events arrive every ~16ms and
    // cancelling on each one starved the loop (the frame was re-armed only when
    // `ticking` was false, which never happened). The rAF loop simply keeps
    // running and reads the latest pointer value.
    const pointerPromise = listen<number | null>(
      "shelf://pointer",
      (event) => {
        pointerYRef.current = event.payload;
        if (event.payload !== null && !tickingRef.current) {
          tickingRef.current = true;
          rafRef.current = requestAnimationFrame(tick);
        }
      },
    );

    return () => {
      void pointerPromise.then((unlisten) => unlisten());
      cancelAnimationFrame(rafRef.current);
    };
  }, [computeFocus, resetColumn]);

  // Reset the scroll position whenever the view changes.
  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = 0;
    }
  }, [filter]);

  const focusItem = useMemo(
    () =>
      focus
        ? items.find((item) => item.id === focus.id) ?? null
        : null,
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
        const buffer = await (
          await fetch(convertFileSrc(path))
        ).arrayBuffer();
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
                  ? "悬停卡片后点星标，把常用内容固定在这里"
                  : "截图或复制内容后会自动挂到这里，单击即可复制"}
              </p>
            </div>
          )}

          {visibleItems.map((item) => {
            const isFocus = focus?.id === item.id;
            const isImage = item.kind === "image" && !!item.imageFile;
            const color = colorValueOf(item.text);
            return (
              <div
                key={item.id}
                data-card-id={item.id}
                ref={(element) => registerCard(item.id, element)}
                className={`s-card${isFocus ? " is-focus" : ""}${
                  isImage ? " is-image" : " is-text"
                }${item.pinned ? " is-pinned" : ""}`}
                onClick={() => copyItem(item)}
                onDoubleClick={() => removeItem(item.id)}
                title="单击复制 · 双击移除"
              >
                <div className="s-card-compact">
                  <div className="s-card-head">
                    <span className="s-card-icon">
                      <TypeGlyph item={item} />
                    </span>
                    <span className="s-card-title">
                      {deriveTitle(item)}
                    </span>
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
                </div>

                {/* In-place expand layer: the card itself grows left and shows
                    the full content instead of spawning a separate panel. */}
                {isFocus && focusItem && (
                  <div
                    className="s-card-expand"
                    style={{
                      top: focus.expandTop,
                      width: EXPAND_WIDTH,
                      height: EXPAND_HEIGHT,
                    }}
                  >
                    <div className="s-expand-meta">
                      <span className="s-expand-source">
                        {focusItem.sourceApp || "未知来源"}
                      </span>
                      <span className="s-expand-time">
                        {fullTime(focusItem.createdAt)}
                      </span>
                      <button
                        className="s-fav"
                        onClick={(event) => togglePin(event, focusItem)}
                        title={focusItem.pinned ? "取消收藏" : "收藏"}
                        aria-label="收藏"
                      >
                        {focusItem.pinned ? "★" : "☆"}
                      </button>
                    </div>

                    <div className="s-expand-body">
                      {isImage ? (
                        <ShelfImage
                          file={focusItem.imageFile ?? ""}
                          className="s-expand-media"
                        />
                      ) : color ? (
                        <div className="s-expand-color">
                          <i style={{ background: color }} />
                          <span className="s-mono">{color}</span>
                        </div>
                      ) : (
                        <p className="s-expand-text">
                          {focusItem.text ?? focusItem.ocrText ?? ""}
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {copiedId === item.id && (
                  <span className="s-copied-pill">已复制</span>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
