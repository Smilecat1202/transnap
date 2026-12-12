import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  decodeBase64,
  decodeUrl,
  encodeBase64,
  encodeUrl,
  formatJson,
  minifyJson,
  toCamelCase,
  toKebabCase,
  toLowerCase,
  toPascalCase,
  toSentenceCase,
  toSimplified,
  toSnakeCase,
  toTitleCase,
  toTraditional,
  toUpperCase,
} from "./text-utils";

type Mode = "json" | "base64" | "url" | "case" | "han";

const MODES: { key: Mode; label: string }[] = [
  { key: "json", label: "JSON" },
  { key: "base64", label: "Base64" },
  { key: "url", label: "URL 编码" },
  { key: "case", label: "大小写" },
  { key: "han", label: "简繁转换" },
];

export default function TextTool() {
  const [mode, setMode] = useState<Mode>("json");
  const [input, setInput] = useState("");
  const [output, setOutput] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [indent, setIndent] = useState(2);

  // Run a transform and route failures to the inline error line instead of
  // throwing out of the event handler.
  const run = (transform: (value: string) => string) => {
    try {
      setOutput(transform(input));
      setError("");
    } catch (e) {
      setOutput("");
      setError((e as Error).message);
    }
  };

  const flash = (message: string) => {
    setNotice(message);
    setTimeout(() => setNotice(""), 1500);
  };

  const copyOutput = async () => {
    if (!output) return;
    try {
      await invoke("copy_text_to_clipboard", { text: output });
      flash("已复制");
    } catch {
      flash("复制失败");
    }
  };

  const swap = () => {
    setInput(output);
    setOutput("");
    setError("");
  };

  const clearAll = () => {
    setInput("");
    setOutput("");
    setError("");
  };

  return (
    <div className="text-tool">
      <nav className="text-sidenav">
        {MODES.map((item) => (
          <button
            key={item.key}
            type="button"
            className={mode === item.key ? "text-sidenav-item active" : "text-sidenav-item"}
            onClick={() => setMode(item.key)}
          >
            {item.label}
          </button>
        ))}
      </nav>

      <div className="text-workspace">
        <div className="text-pane">
          <div className="text-pane-head">
            <span>输入</span>
            {input && (
              <button type="button" className="link-btn" onClick={clearAll}>
                清空
              </button>
            )}
          </div>
          <textarea
            className="tool-input text-area"
            spellCheck={false}
            placeholder="粘贴或输入要处理的文本…"
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
        </div>

        <div className="text-actions">
          {mode === "json" && (
            <>
              <div className="segmented">
                {[2, 4].map((n) => (
                  <button
                    key={n}
                    type="button"
                    className={indent === n ? "seg active" : "seg"}
                    onClick={() => setIndent(n)}
                  >
                    {n} 空格
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="tool-btn primary"
                onClick={() => run((v) => formatJson(v, indent))}
              >
                格式化
              </button>
              <button
                type="button"
                className="tool-btn"
                onClick={() => run(minifyJson)}
              >
                压缩
              </button>
            </>
          )}

          {mode === "base64" && (
            <>
              <button
                type="button"
                className="tool-btn primary"
                onClick={() => run(encodeBase64)}
              >
                编码
              </button>
              <button
                type="button"
                className="tool-btn"
                onClick={() => run(decodeBase64)}
              >
                解码
              </button>
              <button type="button" className="tool-btn" onClick={swap}>
                交换
              </button>
            </>
          )}

          {mode === "url" && (
            <>
              <button
                type="button"
                className="tool-btn primary"
                onClick={() => run(encodeUrl)}
              >
                编码
              </button>
              <button
                type="button"
                className="tool-btn"
                onClick={() => run(decodeUrl)}
              >
                解码
              </button>
              <button type="button" className="tool-btn" onClick={swap}>
                交换
              </button>
            </>
          )}

          {mode === "case" && (
            <div className="text-btn-grid">
              <button type="button" className="tool-btn" onClick={() => run(toUpperCase)}>
                全大写
              </button>
              <button type="button" className="tool-btn" onClick={() => run(toLowerCase)}>
                全小写
              </button>
              <button type="button" className="tool-btn" onClick={() => run(toSentenceCase)}>
                句首大写
              </button>
              <button type="button" className="tool-btn" onClick={() => run(toTitleCase)}>
                词首大写
              </button>
              <button type="button" className="tool-btn" onClick={() => run(toCamelCase)}>
                驼峰
              </button>
              <button type="button" className="tool-btn" onClick={() => run(toPascalCase)}>
                帕斯卡
              </button>
              <button type="button" className="tool-btn" onClick={() => run(toSnakeCase)}>
                下划线
              </button>
              <button type="button" className="tool-btn" onClick={() => run(toKebabCase)}>
                连字符
              </button>
            </div>
          )}

          {mode === "han" && (
            <>
              <button
                type="button"
                className="tool-btn primary"
                onClick={() => run(toTraditional)}
              >
                转繁体
              </button>
              <button
                type="button"
                className="tool-btn"
                onClick={() => run(toSimplified)}
              >
                转简体
              </button>
            </>
          )}
        </div>

        <div className="text-pane">
          <div className="text-pane-head">
            <span>输出</span>
            {output && (
              <button type="button" className="link-btn" onClick={copyOutput}>
                复制
              </button>
            )}
          </div>
          <textarea
            className="tool-input text-area"
            spellCheck={false}
            readOnly
            placeholder="结果显示在这里…"
            value={output}
          />
        </div>

        {error && <div className="text-error">{error}</div>}
      </div>

      {notice && <div className="tool-toast">{notice}</div>}
    </div>
  );
}
