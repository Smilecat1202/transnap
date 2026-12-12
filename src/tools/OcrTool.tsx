import { useCallback, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { OcrBlock } from "../capture/types";

export default function OcrTool() {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const fileInput = useRef<HTMLInputElement | null>(null);

  const flash = (message: string) => {
    setNotice(message);
    setTimeout(() => setNotice(""), 1600);
  };

  const handlePick = () => fileInput.current?.click();

  const handleFile = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file) return;
      const png = Array.from(new Uint8Array(await file.arrayBuffer()));
      setBusy(true);
      try {
        const blocks = await invoke<OcrBlock[]>("recognize_text", { png });
        const lines = blocks
          .slice()
          .sort((a, b) => a.y - b.y || a.x - b.x)
          .map((block) => block.text.trim())
          .filter((line) => line.length > 0)
          .join("\n");
        setText(lines);
        if (!lines) flash("未识别到文字");
      } catch {
        flash("识别失败");
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  const handleCopy = async () => {
    if (!text) return;
    try {
      await invoke("copy_text_to_clipboard", { text });
      flash("已复制");
    } catch {
      flash("复制失败");
    }
  };

  return (
    <div className="tool-body">
      <section className="tool-card">
        <h2>图片文字识别</h2>
        <p className="tool-desc">使用系统原生 OCR，离线提取图片中的文字。</p>
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          hidden
          onChange={handleFile}
        />
        <div className="tool-row">
          <button type="button" className="tool-btn primary" onClick={handlePick}>
            {busy ? "识别中…" : "选择图片"}
          </button>
          {text && (
            <button type="button" className="tool-btn" onClick={handleCopy}>
              复制文本
            </button>
          )}
        </div>
        {text && (
          <textarea
            className="tool-input ocr-result"
            value={text}
            onChange={(event) => setText(event.target.value)}
            rows={12}
            spellCheck={false}
          />
        )}
      </section>
      {notice && <div className="tool-toast">{notice}</div>}
    </div>
  );
}
