import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";

export default function QrTool() {
  const [source, setSource] = useState("");
  const [qrPng, setQrPng] = useState<number[] | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [decoded, setDecoded] = useState<string[]>([]);
  const fileInput = useRef<HTMLInputElement | null>(null);

  // Revoke the object URL on change/unmount to avoid leaking blobs.
  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const flash = (message: string) => {
    setNotice(message);
    setTimeout(() => setNotice(""), 1600);
  };

  const handleGenerate = useCallback(async () => {
    const text = source.trim();
    if (!text) {
      flash("请输入内容");
      return;
    }
    setBusy(true);
    try {
      const png = await invoke<number[]>("generate_qr", { text });
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      const blob = new Blob([Uint8Array.from(png)], { type: "image/png" });
      setQrPng(png);
      setPreviewUrl(URL.createObjectURL(blob));
    } catch {
      flash("生成失败");
    } finally {
      setBusy(false);
    }
  }, [source, previewUrl]);

  const handleCopyImage = useCallback(async () => {
    if (!qrPng) return;
    try {
      await invoke("copy_png_to_clipboard", { png: qrPng });
      flash("已复制图片");
    } catch {
      flash("复制失败");
    }
  }, [qrPng]);

  const handleSave = useCallback(async () => {
    if (!qrPng) return;
    try {
      const name = await invoke<string>("save_image_to_pictures", {
        png: qrPng,
        defaultName: "transnap-qr.png",
      });
      flash(`已保存 ${name}`);
    } catch {
      flash("保存失败");
    }
  }, [qrPng]);

  const handlePickFile = () => fileInput.current?.click();

  const handleFile = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file) return;
      const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
      try {
        const results = await invoke<string[]>("decode_qr", { png: bytes });
        setDecoded(results);
        if (results.length === 0) flash("未识别到二维码");
      } catch {
        flash("识别失败");
      }
    },
    [],
  );

  const isHttp = (value: string) => /^https?:\/\//i.test(value);

  return (
    <div className="tool-body">
      <section className="tool-card">
        <h2>生成二维码</h2>
        <textarea
          className="tool-input"
          placeholder="输入文字或链接…"
          value={source}
          onChange={(event) => setSource(event.target.value)}
          rows={4}
        />
        <div className="tool-row">
          <button
            type="button"
            className="tool-btn primary"
            onClick={handleGenerate}
            disabled={busy}
          >
            {busy ? "生成中…" : "生成"}
          </button>
          {qrPng && (
            <>
              <button type="button" className="tool-btn" onClick={handleCopyImage}>
                复制图片
              </button>
              <button type="button" className="tool-btn" onClick={handleSave}>
                保存
              </button>
            </>
          )}
        </div>
        {previewUrl && (
          <img className="qr-preview" src={previewUrl} alt="二维码预览" />
        )}
      </section>

      <section className="tool-card">
        <h2>识别二维码</h2>
        <p className="tool-desc">选择一张含二维码的图片，离线解码。</p>
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          hidden
          onChange={handleFile}
        />
        <div className="tool-row">
          <button type="button" className="tool-btn" onClick={handlePickFile}>
            选择图片
          </button>
        </div>
        {decoded.length > 0 && (
          <ul className="decode-list">
            {decoded.map((item) => (
              <li key={item}>
                <span className="decode-text">{item}</span>
                <span className="decode-actions">
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() =>
                      invoke("copy_text_to_clipboard", { text: item }).then(() =>
                        flash("已复制"),
                      )
                    }
                  >
                    复制
                  </button>
                  {isHttp(item) && (
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() => openUrl(item)}
                    >
                      打开
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {notice && <div className="tool-toast">{notice}</div>}
    </div>
  );
}
