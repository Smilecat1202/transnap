import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { SVGProps } from "react";
import { IconTranslate, IconCopy } from "../capture/icons";
import { toast } from "../components/toast";
import "./selection-bar.css";

type IconProps = SVGProps<SVGSVGElement>;

function iconBase(props: IconProps) {
  return {
    width: 16,
    height: 16,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    ...props,
  };
}

function IconSearch(props: IconProps) {
  return (
    <svg {...iconBase(props)}>
      <circle cx="11" cy="11" r="7" />
      <line x1="21" y1="21" x2="16.65" y2="16.65" />
    </svg>
  );
}

function IconSparkles(props: IconProps) {
  return (
    <svg {...iconBase(props)}>
      <path d="M12 3 13.4 7.6 18 9l-4.6 1.4L12 15l-1.4-4.6L6 9l4.6-1.4L12 3Z" />
      <path d="M19 14l.7 2.3L22 17l-2.3.7L19 20l-.7-2.3L16 17l2.3-.7L19 14Z" />
    </svg>
  );
}

interface ResultState {
  kind: "translate" | "explain" | "polish" | "error";
  content: string;
  loading: boolean;
}

const RESULT_TITLE: Record<ResultState["kind"], string> = {
  translate: "译文",
  explain: "解释",
  polish: "润色",
  error: "出错了",
};

export default function SelectionBar() {
  const [text, setText] = useState("");
  const [result, setResult] = useState<ResultState | null>(null);
  const [aiMenu, setAiMenu] = useState(false);
  const resultRef = useRef<HTMLDivElement>(null);

  const reset = useCallback(() => {
    setResult(null);
    setAiMenu(false);
  }, []);

  // Pull the captured text once (new window) and refresh on later bar-text.
  useEffect(() => {
    invoke<string>("get_bar_text")
      .then((value) => setText(value))
      .catch(() => undefined);

    const unlisten = listen<string>("bar-text", (event) => {
      setText(event.payload);
      reset();
    });

    return () => {
      unlisten.then((stop) => stop());
    };
  }, [reset]);

  // Keep the native window sized to the inline result. When there is no result
  // pane, collapse back to the single-row height.
  useEffect(() => {
    const el = resultRef.current;
    if (!el) {
      invoke("collapse").catch(() => undefined);
      return;
    }
    const sync = () =>
      invoke("resize_for_result", { contentHeight: el.offsetHeight }).catch(
        () => undefined,
      );
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => observer.disconnect();
  }, [result, aiMenu]);

  // Esc closes the bar.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") getCurrentWindow().close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const runTranslate = useCallback(async () => {
    setAiMenu(false);
    setResult({ kind: "translate", content: "", loading: true });
    try {
      const translated = await invoke<string>("translate_text", { text });
      setResult({ kind: "translate", content: translated, loading: false });
    } catch (reason) {
      setResult({ kind: "error", content: String(reason), loading: false });
    }
  }, [text]);

  const runCopy = useCallback(async () => {
    try {
      await invoke("copy_text_to_clipboard", { text });
      toast.success("已复制");
    } catch {
      toast.error("复制失败");
    }
  }, [text]);

  const runSearch = useCallback(() => {
    void openUrl(
      `https://www.google.com/search?q=${encodeURIComponent(text)}`,
    );
  }, [text]);

  const runAi = useCallback(
    async (mode: "explain" | "polish") => {
      setAiMenu(false);
      setResult({ kind: mode, content: "", loading: true });
      try {
        const output = await invoke<string>("rewrite_text", { text, mode });
        setResult({ kind: mode, content: output, loading: false });
      } catch (reason) {
        setResult({ kind: "error", content: String(reason), loading: false });
      }
    },
    [text],
  );

  return (
    <div className="bar-root">
      <div className="bar-row">
        <button
          type="button"
          className="bar-btn"
          onClick={() => void runTranslate()}
          title="翻译"
        >
          <IconTranslate />
          <span>翻译</span>
        </button>
        <button
          type="button"
          className="bar-btn"
          onClick={() => void runCopy()}
          title="复制"
        >
          <IconCopy />
          <span>复制</span>
        </button>
        <button
          type="button"
          className="bar-btn"
          onClick={runSearch}
          title="搜索"
        >
          <IconSearch />
          <span>搜索</span>
        </button>
        <div className="bar-btn-wrap">
          <button
            type="button"
            className={`bar-btn${aiMenu ? " active" : ""}`}
            onClick={() => setAiMenu((open) => !open)}
            title="AI 解释 / 润色"
          >
            <IconSparkles />
            <span>AI</span>
          </button>
          {aiMenu ? (
            <div className="ai-menu">
              <button
                type="button"
                className="ai-menu-item"
                onClick={() => void runAi("explain")}
              >
                解释
              </button>
              <button
                type="button"
                className="ai-menu-item"
                onClick={() => void runAi("polish")}
              >
                润色
              </button>
            </div>
          ) : null}
        </div>
      </div>

      <div ref={resultRef} className="bar-result" aria-live="polite">
        {result ? (
          <div className={`bar-result-body kind-${result.kind}`}>
            <p className="bar-result-title">{RESULT_TITLE[result.kind]}</p>
            <div className="bar-result-content">
              {result.loading ? (
                <span className="bar-loading">处理中…</span>
              ) : (
                result.content
              )}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
