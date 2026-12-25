import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { toast } from "../components/toast";
import { renderTextToPng } from "../components/textPin";
import BoyenoteButton from "../components/BoyenoteButton";
import {
  fetchBoyenoteStatus,
  type BoyenotePayload,
} from "../components/boyenote";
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

// A short-lived clone of a card that flies from the card's resting position to
// the cursor when the user clicks to copy. The original card stays in flow;
// only this overlay moves. `armed` flips on the next frame to start the motion.
interface FlyClone {
  key: number;
  item: HistoryItem;
  left: number;
  top: number;
  width: number;
  height: number;
  dx: number;
  dy: number;
  armed: boolean;
}

// A standalone hex color value or an "r, g, b" triple gets a real color
// swatch instead of plain text.
const HEX_COLOR =
  /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const RGB_TRIPLE = /^\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*$/;

// Return a CSS-ready color for a standalone color string, or null when the
// text is not a single color value. Hex strings pass through; an "r, g, b"
// triple (the picker's Snipaste-style output) is converted to rgb().
function colorValueOf(text: string | null): string | null {
  if (!text) return null;
  const value = text.trim();
  if (HEX_COLOR.test(value)) return value;
  const match = RGB_TRIPLE.exec(value);
  if (match) {
    const channels = match.slice(1, 4).map(Number);
    if (channels.every((channel) => channel <= 255)) {
      const [r, g, b] = channels;
      return `rgb(${r}, ${g}, ${b})`;
    }
  }
  return null;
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

// Compact card title. A color card shows its hex; text and image cards lead
// with the source app so the user can tell where the content came from
// ("豆包文本" / "豆包截图"). The CSS single-line ellipsis handles truncation.
function deriveTitle(item: HistoryItem): string {
  const color = colorValueOf(item.text);
  if (color) {
    const value = item.text?.trim() ?? color;
    // Hex already self-describes with "#"; label the bare r, g, b triple.
    return value.startsWith("#") ? value : `RGB ${value}`;
  }

  const app = item.sourceApp?.trim();
  if (item.kind === "image") {
    return app ? `${app}截图` : "截图";
  }
  // Text snippet: name the source app first; fall back to the content when no
  // source was recorded.
  if (app) return `${app}文本`;
  const first = (item.text ?? "")
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean);
  return first ?? "文本片段";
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
    return <div className="s-card-loading">加载中…</div>;
  }
  return (
    <img className={className} src={url} alt="截图" loading="lazy" draggable={false} />
  );
}

// Crisp vector star: outlined when not pinned, filled when pinned. Replaces the
// old text glyph so the control stays sharp and needs no opaque blocking tile.
function StarIcon({ filled }: { filled: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" />
    </svg>
  );
}

const FILTERS: { key: ShelfFilter; label: string }[] = [
  { key: "recent", label: "最近" },
  { key: "pinned", label: "收藏" },
];

// Slide-out duration in shelf.css; the click-through re-arm sits just past it.
const REARM_DELAY = 300;

// Cursor movement (CSS px) below this between two polls counts as "stationary".
// At the 50 ms active poll rate a genuinely moving pointer crosses it quickly,
// while a still pointer (even as cards animate underneath) stays locked.
const POINTER_STATIONARY_PX = 2;

// Render the list in pages so a long history does not mount hundreds of cards
// (and fire hundreds of image IPC calls) on the first reveal.
const PAGE_SIZE = 40;

export default function ShelfWindow() {
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [copiedId, setCopiedId] = useState<string>("");
  const [filter, setFilter] = useState<ShelfFilter>("recent");
  const [open, setOpen] = useState(false);
  // The single expanded card. Only its id is needed; the detail region lives
  // inside the card itself rather than in a separate floating panel.
  const [focusId, setFocusId] = useState<string | null>(null);
  // The clone currently flying toward the cursor, if any.
  const [fly, setFly] = useState<FlyClone | null>(null);
  // Brief "已收藏/已取消" bubble anchored to the card that was just toggled.
  const [pinFeedback, setPinFeedback] = useState<{
    id: string;
    pinned: boolean;
  } | null>(null);
  // The Boyenote quick-save only exists for users who actively paired it;
  // everyone else gets no in-card entry at all.
  const [boyenotePaired, setBoyenotePaired] = useState(false);

  // In-panel search across the full history. Entering search mode swaps the
  // header for a search box and the list for the filtered results.
  const [searching, setSearching] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [searchResults, setSearchResults] = useState<HistoryItem[]>([]);
  // How many cards are currently mounted; grows as the user scrolls.
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  // Two-step clear: the first click arms "confirm", a second click within the
  // window really clears; it auto-cancels so a stray click can't wipe the shelf.
  const [confirmClear, setConfirmClear] = useState(false);

  const cardRefs = useRef(new Map<string, HTMLDivElement>());
  const listRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef(0);
  const flyTimerRef = useRef(0);
  const pinTimerRef = useRef(0);
  // Last viewport-relative cursor Y emitted by the native poller. When the
  // pointer barely moves between polls we keep the active card instead of
  // re-hit-testing against rectangles that are mid-animation.
  const lastPointerYRef = useRef<number | null>(null);
  // Mirror of focusId readable inside the polling closure without re-running
  // the effect; used to keep the active card "sticky" across pointer jitter.
  const focusIdRef = useRef<string | null>(null);
  // Auto-cancels an armed clear confirmation after a short window.
  const clearTimerRef = useRef(0);

  useEffect(() => {
    focusIdRef.current = focusId;
  }, [focusId]);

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
    // The shelf is the single clipboard surface and lists the full history.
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
      setFocusId(null);
      lastPointerYRef.current = null;
      setSearching(false);
      setSearchQuery("");
      setDebouncedSearch("");
      setSearchResults([]);
      // Return the column to the top for the next reveal.
      if (listRef.current) {
        listRef.current.scrollTop = 0;
      }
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
    // Poll only while the panel is open; a closed panel needs no live refresh.
    if (!open) return;
    const timer = window.setInterval(refresh, 2000);
    return () => window.clearInterval(timer);
  }, [refresh, open]);

  // Native Esc (forwarded from the Rust NSEvent monitor) exits the search first,
  // and closes the panel only when not searching.
  useEffect(() => {
    const escPromise = listen("shelf://esc", () => {
      if (searching) {
        exitSearch();
      } else {
        void invoke("shelf_close");
      }
    });
    return () => {
      void escPromise.then((unlisten) => unlisten());
    };
  }, [searching]);

  useEffect(() => {
    fetchBoyenoteStatus()
      .then((value) => setBoyenotePaired(value.installed && value.paired))
      .catch(() => undefined);
  }, []);

  // Debounce the in-panel search input.
  useEffect(() => {
    if (!searching) return;
    const timer = setTimeout(() => setDebouncedSearch(searchQuery), 260);
    return () => clearTimeout(timer);
  }, [searchQuery, searching]);

  // Search the full history whenever the debounced term changes.
  useEffect(() => {
    if (!searching) return;
    if (!debouncedSearch.trim()) {
      setSearchResults([]);
      return;
    }
    invoke<HistoryItem[]>("search_items", {
      query: debouncedSearch,
      kind: "all",
    })
      .then(setSearchResults)
      .catch(() => setSearchResults([]));
  }, [debouncedSearch, searching]);

  const exitSearch = useCallback(() => {
    setSearching(false);
    setSearchQuery("");
    setDebouncedSearch("");
    setSearchResults([]);
  }, []);

  // Keep the expanded card inside the visible band by scrolling the native
  // list. The card grows in normal flow (neighbours are pushed, never covered);
  // we only adjust scrollTop when the card would leave the viewport.
  const keepInView = useCallback((id: string | null) => {
    const listEl = listRef.current;
    if (!listEl || !id) return;
    const card = cardRefs.current.get(id);
    if (!card) return;
    const cardRect = card.getBoundingClientRect();
    const listRect = listEl.getBoundingClientRect();
    const overflowTop = cardRect.top - listRect.top - 6;
    const overflowBottom = cardRect.bottom - listRect.bottom + 14;
    if (overflowTop < 0) {
      listEl.scrollTop += overflowTop;
    } else if (overflowBottom > 0) {
      listEl.scrollTop += overflowBottom;
    }
  }, []);

  // A non-activating transparent window doesn't receive reliable WebView mouse
  // events, so Rust polls the real cursor and emits the viewport-relative Y
  // (null once the pointer leaves). Hit-test the live card rectangles.
  useEffect(() => {
    const hitTest = (clientY: number): string | null => {
      const rects: Array<{ id: string; top: number; bottom: number }> = [];
      cardRefs.current.forEach((card, id) => {
        const rect = card.getBoundingClientRect();
        rects.push({ id, top: rect.top, bottom: rect.bottom });
      });
      if (rects.length === 0) return null;
      rects.sort((a, b) => a.top - b.top);

      // 1. Strict in-rect hit: the pointer is physically inside a card.
      // Cards never overlap in normal flow, so at most one can match.
      const inside = rects.find((r) => clientY >= r.top && clientY <= r.bottom);
      if (inside) return inside.id;

      // 2. The pointer sits in a gap (or above/below). Keep the active card
      // "sticky": hovering a gap never flips between neighbours, and only
      // entering another card's rectangle switches focus. This removes the
      // edge flicker where the accordion opened and closed in a tight loop.
      const current = focusIdRef.current;
      if (current && rects.some((r) => r.id === current)) return current;

      // No active focus yet (pointer just entered): fall back to nearest centre.
      let hit: string | null = null;
      let bestDistance = Infinity;
      for (const r of rects) {
        const center = (r.top + r.bottom) / 2;
        const distance = Math.abs(center - clientY);
        if (distance < bestDistance) {
          bestDistance = distance;
          hit = r.id;
        }
      }
      return hit;
    };

    const apply = (clientY: number) => {
      setFocusId(hitTest(clientY));
    };

    const reset = () => {
      setFocusId(null);
    };

    const pointerPromise = listen<number | null>(
      "shelf://pointer",
      (event) => {
        cancelAnimationFrame(rafRef.current);
        if (event.payload === null) {
          lastPointerYRef.current = null;
          rafRef.current = requestAnimationFrame(reset);
        } else {
          const y = event.payload;
          const lastY = lastPointerYRef.current;
          lastPointerYRef.current = y;
          // Pointer is effectively stationary and a card is already active:
          // keep it. Re-hit-testing here would bounce focus between neighbours
          // whose rectangles are changing from the accordion, image load, or
          // the keepInView scroll. A real physical move re-runs the hit test.
          if (
            lastY !== null &&
            focusIdRef.current !== null &&
            Math.abs(y - lastY) < POINTER_STATIONARY_PX
          ) {
            return;
          }
          rafRef.current = requestAnimationFrame(() => apply(y));
        }
      },
    );

    return () => {
      void pointerPromise.then((unlisten) => unlisten());
      cancelAnimationFrame(rafRef.current);
    };
  }, [open]);

  // Keep the focused card in view, but only after the expand animation has
  // finished. Scrolling against an intermediate height moved the list several
  // times per hover, which read as a bounce. One adjustment at the end keeps
  // the card visible without fighting the transition.
  useEffect(() => {
    if (!focusId) return;
    const timer = window.setTimeout(() => keepInView(focusId), 360);
    return () => window.clearTimeout(timer);
  }, [focusId, keepInView]);

  // Reset the scroll position and paging whenever the view changes.
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
    if (listRef.current) {
      listRef.current.scrollTop = 0;
    }
  }, [filter, searching]);

  const visibleItems = useMemo(() => {
    if (searching) return searchResults;
    return filter === "pinned" ? items.filter((item) => item.pinned) : items;
  }, [searching, searchResults, filter, items]);

  // Only the mounted page is turned into DOM nodes.
  const pagedItems = useMemo(
    () => visibleItems.slice(0, visibleCount),
    [visibleItems, visibleCount],
  );

  // Load the next page before the list reaches the bottom.
  const handleListScroll = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    const remaining = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (remaining < 320 && visibleCount < visibleItems.length) {
      setVisibleCount((count) => Math.min(count + PAGE_SIZE, visibleItems.length));
    }
  }, [visibleCount, visibleItems.length]);

  // Spawn a clone of the card at its resting rectangle and send it to the
  // cursor (a macOS "genie"-style confirmation). The original card never moves.
  const launchFly = (item: HistoryItem, event: React.MouseEvent) => {
    const card = cardRefs.current.get(item.id);
    if (!card) return;
    const rect = card.getBoundingClientRect();
    window.clearTimeout(flyTimerRef.current);
    const key = Date.now();
    setFly({
      key,
      item,
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      dx: event.clientX - (rect.left + rect.width / 2),
      dy: event.clientY - (rect.top + rect.height / 2),
      armed: false,
    });
    // Paint the clone at its origin first, then arm on the next frame so the
    // transition runs from the card toward the pointer rather than jumping.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        setFly((current) =>
          current && current.key === key ? { ...current, armed: true } : current,
        );
      });
    });
    flyTimerRef.current = window.setTimeout(() => setFly(null), 560);
  };

  const copyItem = async (item: HistoryItem, event: React.MouseEvent) => {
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
      launchFly(item, event);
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

  // Disarm the confirmation and drop its auto-cancel timer.
  const cancelClearConfirm = useCallback(() => {
    if (clearTimerRef.current) {
      window.clearTimeout(clearTimerRef.current);
      clearTimerRef.current = 0;
    }
    setConfirmClear(false);
  }, []);

  // First click arms the confirmation; the second click within the window
  // really clears. A stray click harmlessly times out instead of wiping data.
  const handleClearClick = () => {
    if (!confirmClear) {
      setConfirmClear(true);
      clearTimerRef.current = window.setTimeout(() => {
        setConfirmClear(false);
        clearTimerRef.current = 0;
      }, 3000);
      return;
    }
    void clearShelf();
  };

  // Clear every non-pinned item in place; favorites are kept by the backend.
  const clearShelf = async () => {
    cancelClearConfirm();
    try {
      const count = await invoke<number>("clear_unpinned");
      toast.success(`已清空 ${count} 条，收藏已保留`);
      refresh();
    } catch (error) {
      toast.error(`清空失败：${String(error)}`);
    }
  };

  // Any navigation that hides the button (panel close, tab switch, search)
  // also disarms the confirmation so a later click can't fire a stale arm.
  useEffect(() => {
    if (!open || filter !== "recent" || searching) {
      cancelClearConfirm();
    }
  }, [open, filter, searching, cancelClearConfirm]);

  const togglePin = async (
    event: React.MouseEvent,
    item: HistoryItem,
  ) => {
    event.stopPropagation();
    const next = !item.pinned;
    try {
      await invoke("set_item_pinned", { id: item.id, pinned: next });
      refresh();
      // Anchor the feedback to the card itself so it stays beside the star the
      // user just clicked, instead of flashing at the far bottom of the panel.
      setPinFeedback({ id: item.id, pinned: next });
      window.clearTimeout(pinTimerRef.current);
      pinTimerRef.current = window.setTimeout(() => setPinFeedback(null), 1400);
    } catch (error) {
      toast.error(`操作失败：${String(error)}`);
    }
  };

  // Pin the item onto the screen (carried over from the former history window).
  const pinItem = async (event: React.MouseEvent, item: HistoryItem) => {
    event.stopPropagation();
    try {
      if (item.kind === "text" && item.text) {
        const rendered = await renderTextToPng(item.text);
        const { x, y } = centerPosition(rendered.width, rendered.height);
        await invoke("pin_capture", {
          png: rendered.png,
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
          png: new Uint8Array(buffer),
          x,
          y,
          width,
          height,
        });
      }
      toast.success("已贴图");
    } catch (error) {
      console.error("pin failed", error);
      toast.error(`贴图失败：${String(error)}`);
    }
  };

  return (
    <div className={`shelf-root ${open ? "is-open" : ""}`}>
      <div className="shelf-panel">
        {/* The search box expands inline in this same row, in place of the
            search button, instead of jumping up into a separate header. */}
        <div className="shelf-filter-row">
          <div
            className={`shelf-filters ${searching ? "is-hidden" : ""}`}
            role="tablist"
            aria-label="内容视图"
          >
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
          {filter === "recent" &&
            !searching &&
            items.some((it) => !it.pinned) && (
              <button
                type="button"
                className={`shelf-clear ${confirmClear ? "is-armed" : ""}`}
                onClick={handleClearClick}
                title={confirmClear ? "再次点击确认清空（收藏保留）" : "清空（保留收藏）"}
              >
                {confirmClear ? "确认清空" : "清空"}
              </button>
            )}
          <div className={`shelf-search-slot ${searching ? "is-searching" : ""}`}>
            <input
              autoFocus
              className="shelf-search-input"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") exitSearch();
              }}
              placeholder="搜索全部历史…"
              aria-label="搜索全部历史"
            />
            {searching ? (
              <button
                type="button"
                className="shelf-search-exit"
                aria-label="退出搜索"
                onClick={exitSearch}
              >
                ×
              </button>
            ) : (
              <button
                type="button"
                className="shelf-search-btn"
                aria-label="搜索置物架"
                onClick={() => setSearching(true)}
              >
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="11" cy="11" r="7" />
                  <path d="m21 21-4.3-4.3" />
                </svg>
              </button>
            )}
          </div>
        </div>

        <div className="shelf-list" ref={listRef} onScroll={handleListScroll}>
          {visibleItems.length === 0 && (
            <div className="shelf-empty">
              <div className="shelf-empty-glyph">✦</div>
              <p className="shelf-empty-title">
                {searching
                  ? "没有匹配的内容"
                  : filter === "pinned"
                    ? "还没有收藏"
                    : items.length === 0
                      ? "还没有内容"
                      : "这里没有匹配项"}
              </p>
              {!searching && (
                <p className="shelf-empty-desc">
                  鼠标移到卡片上即可预览，单击复制、双击移除
                </p>
              )}
            </div>
          )}

          {pagedItems.map((item) => {
            const isImage = item.kind === "image" && !!item.imageFile;
            const color = colorValueOf(item.text);
            const isFocus = focusId === item.id;
            return (
              <div
                key={item.id}
                ref={(element) => registerCard(item.id, element)}
                className={`s-card ${isImage ? "is-image" : "is-text"} ${
                  color ? "is-color" : ""
                } ${item.pinned ? "is-pinned" : ""} ${
                  isFocus ? "is-focus" : ""
                } ${boyenotePaired ? "is-boyenote" : ""}`}
                onClick={(event) => copyItem(item, event)}
                onDoubleClick={() => removeItem(item.id)}
                title="单击复制 · 双击移除"
              >
                <div className="s-card-head">
                  <span className="s-card-icon">
                    {color ? (
                      <span
                        className="s-card-swatch"
                        style={{ background: color }}
                      />
                    ) : (
                      <TypeGlyph item={item} />
                    )}
                  </span>
                  <span className="s-card-title">{deriveTitle(item)}</span>
                  <span
                    className="s-card-time"
                    title={fullTime(item.createdAt)}
                  >
                    {relativeTime(item.createdAt)}
                  </span>
                  {/* Hover-revealed action group in the head's right slot:
                      the Boyenote quick-save (paired users only) sits next to
                      the favorite capsule instead of wrapping to its own row.
                      On hover the timestamp fades out and this group fades in
                      over the same spot. The wrapper swallows clicks so they
                      never copy or remove the card. */}
                  <div
                    className="s-card-head-actions"
                    onClick={(event) => event.stopPropagation()}
                    onDoubleClick={(event) => event.stopPropagation()}
                  >
                    {boyenotePaired && (
                      <BoyenoteButton
                        icon
                        pairedOnly
                        className="s-card-save-icon"
                        payload={async () => {
                          const payload: BoyenotePayload = {
                            title: deriveTitle(item),
                            // 图片卡片只存图，不把 OCR 文本混入正文；
                            // 文本卡片才用文字内容。
                            markdown:
                              item.kind === "text" ? (item.text ?? "") : "",
                          };
                          if (item.kind === "image" && item.imageFile) {
                            payload.imagePath = await invoke<string>(
                              "image_path",
                              { file: item.imageFile },
                            );
                          }
                          return payload;
                        }}
                      />
                    )}
                    <button
                      type="button"
                      className="s-pin-btn"
                      onClick={(event) => pinItem(event, item)}
                      title="贴图到屏幕"
                      aria-label="贴图"
                    >
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={2}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M12 17v5" />
                        <path d="M9 3h6l-1 7 3 3H7l3-3-1-7z" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className={`s-fav-pill ${item.pinned ? "is-pinned" : ""}`}
                      onClick={(event) => togglePin(event, item)}
                      title={item.pinned ? "取消收藏" : "收藏（不过期）"}
                      aria-label="收藏"
                    >
                      <StarIcon filled={item.pinned} />
                    </button>
                  </div>
                </div>

                {/* One body per card. The same element shows the compact
                    preview (clipped by a small max-height) and, on hover,
                    expands in place to the full content — there is no separate
                    detail module. Color cards have no body and stay compact. */}
                {!color && (
                  <div
                    className={`s-card-body ${
                      isImage ? "is-image-body" : "is-text-body"
                    }`}
                  >
                    {isImage ? (
                      <ShelfImage
                        file={item.imageFile as string}
                        className="s-card-media"
                      />
                    ) : (
                      <p className="s-card-fulltext">
                        {item.text ?? item.ocrText ?? ""}
                      </p>
                    )}
                  </div>
                )}

                {copiedId === item.id && (
                  <span className="s-copied-pill">✓ 已复制</span>
                )}

                {pinFeedback?.id === item.id && (
                  <span
                    className={`s-pin-tip ${
                      pinFeedback.pinned ? "is-on" : "is-off"
                    }`}
                    role="status"
                  >
                    {pinFeedback.pinned ? "已收藏" : "已取消"}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {fly && (
        <div
          className={`s-fly ${fly.armed ? "is-armed" : ""}`}
          style={
            {
              left: fly.left,
              top: fly.top,
              width: fly.width,
              height: fly.height,
              "--fly-dx": `${fly.dx}px`,
              "--fly-dy": `${fly.dy}px`,
            } as React.CSSProperties
          }
        >
          <div className="s-card-head">
            <span className="s-card-icon">
              {colorValueOf(fly.item.text) ? (
                <span
                  className="s-card-swatch"
                  style={{
                    background: colorValueOf(fly.item.text) ?? undefined,
                  }}
                />
              ) : (
                <TypeGlyph item={fly.item} />
              )}
            </span>
            <span className="s-card-title">{deriveTitle(fly.item)}</span>
          </div>
        </div>
      )}
    </div>
  );
}
