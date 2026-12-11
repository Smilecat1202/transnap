import { useCallback, useEffect, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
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

export default function HistoryWindow() {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [results, setResults] = useState<HistoryItem[]>([]);

  const runSearch = useCallback(() => {
    invoke<HistoryItem[]>("search_items", { query, kind: filter })
      .then(setResults)
      .catch(() => {});
  }, [query, filter]);

  useEffect(() => {
    runSearch();
  }, [runSearch]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") getCurrentWindow().close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const copyItem = async (item: HistoryItem) => {
    try {
      if (item.kind === "text" && item.text) {
        await navigator.clipboard.writeText(item.text);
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
    } catch {
      /* refocus and retry if needed */
    }
  };

  const removeItem = async (id: string) => {
    try {
      await invoke("delete_item", { id });
      runSearch();
    } catch {
      /* ignore */
    }
  };

  const filters: { value: Filter; label: string }[] = [
    { value: "all", label: "全部" },
    { value: "text", label: "文本" },
    { value: "image", label: "图片" },
  ];

  return (
    <div className="history-root">
      <div className="history-searchbar">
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
        {results.length === 0 && (
          <div className="history-empty">没有匹配的内容</div>
        )}

        {results.map((item) => (
          <div
            key={item.id}
            className="history-item"
            onClick={() => copyItem(item)}
            onDoubleClick={() => removeItem(item.id)}
            title="单击复制 · 双击移除"
          >
            {item.kind === "image" && item.imageFile ? (
              <ResultThumb file={item.imageFile} />
            ) : (
              <div className="history-text">
                {item.text ?? item.ocrText ?? ""}
              </div>
            )}
            <div className="history-meta">
              <span>
                {relativeTime(item.createdAt)}
                {item.sourceApp ? ` · ${item.sourceApp}` : ""}
              </span>
              {item.pinned && <span className="history-star">★</span>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
