import { useCallback, useRef, useState } from "react";
import type { ChangeEvent, DragEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openPath } from "@tauri-apps/plugin-opener";
import { toast } from "../components/toast";

interface BatchSummary {
  outputDir: string;
  succeeded: {
    name: string;
    originalSize: number;
    outputSize: number;
    width: number;
    height: number;
  }[];
  failed: [string, string][];
}

type ResizeMode = "none" | "percent" | "longest";
type Format = "keep" | "png" | "jpeg" | "webp";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// Dedupe key that keeps same-named images from different folders. The relative
// path distinguishes folders; size/lastModified disambiguate plain file-picker
// selections (which carry no relative path).
function fileKey(file: File): string {
  return `${file.webkitRelativePath}::${file.name}::${file.size}::${file.lastModified}`;
}

export default function BatchTool() {
  const [files, setFiles] = useState<File[]>([]);
  const [format, setFormat] = useState<Format>("jpeg");
  const [quality, setQuality] = useState(80);
  const [resizeMode, setResizeMode] = useState<ResizeMode>("none");
  const [percent, setPercent] = useState(50);
  const [longestEdge, setLongestEdge] = useState(1920);
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState<BatchSummary | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement | null>(null);

  const handlePick = () => fileInput.current?.click();

  // Shared by the file picker and drag-and-drop so both dedupe by the composite
  // key rather than the bare file name.
  const appendFiles = (picked: File[]) => {
    setFiles((prev) => {
      const seen = new Set(prev.map(fileKey));
      return [...prev, ...picked.filter((file) => !seen.has(fileKey(file)))];
    });
    setSummary(null);
  };

  const handleFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(event.target.files ?? []);
    event.target.value = "";
    appendFiles(picked);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    const dropped = Array.from(event.dataTransfer.files).filter((file) =>
      file.type.startsWith("image/"),
    );
    if (dropped.length === 0) {
      toast.error("请拖入图片文件");
      return;
    }
    appendFiles(dropped);
  };

  const removeFile = (key: string) =>
    setFiles((prev) => prev.filter((file) => fileKey(file) !== key));

  const run = useCallback(async () => {
    if (files.length === 0) return;
    setBusy(true);
    try {
      const inputs = await Promise.all(
        files.map(async (file) => ({
          name: file.name,
          bytes: Array.from(new Uint8Array(await file.arrayBuffer())),
        })),
      );
      const result = await invoke<BatchSummary>("process_images", {
        inputs,
        options: {
          format,
          quality,
          resizeMode,
          percent,
          longestEdge,
        },
      });
      setSummary(result);
      toast.success(
        `处理完成：成功 ${result.succeeded.length} 张，失败 ${result.failed.length} 张`,
      );
    } catch (error) {
      toast.error(`处理失败：${String(error)}`);
    } finally {
      setBusy(false);
    }
  }, [files, format, quality, resizeMode, percent, longestEdge]);

  const openOutput = () => {
    if (!summary) return;
    openPath(summary.outputDir).catch((error) =>
      toast.error(`打开失败：${String(error)}`),
    );
  };

  return (
    <div className="tool-body">
      <section className="tool-card">
        <h2>选择图片</h2>
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={handleFiles}
        />
        <div
          className={`dropzone ${dragging ? "dragging" : ""}`}
          onClick={handlePick}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
        >
          <p className="dropzone-title">点击添加，或将图片拖到这里</p>
          <p className="dropzone-desc">支持多张图片批量处理</p>
        </div>
        <div className="tool-row">
          {files.length > 0 && (
            <button
              type="button"
              className="tool-btn"
              onClick={() => setFiles([])}
            >
              清空
            </button>
          )}
        </div>
        {files.length > 0 && (
          <ul className="file-list">
            {files.map((file) => (
              <li key={fileKey(file)}>
                <span>{file.name}</span>
                <button
                  type="button"
                  className="link-btn danger"
                  onClick={() => removeFile(fileKey(file))}
                >
                  移除
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {files.length > 0 && (
        <section className="tool-card">
          <h2>处理设置</h2>

          <div className="option-group">
            <label className="option-label">输出格式</label>
            <div className="segmented">
              {(
                [
                  ["keep", "保持原格式"],
                  ["png", "PNG"],
                  ["jpeg", "JPG"],
                  ["webp", "WebP"],
                ] as [Format, string][]
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={format === value ? "seg active" : "seg"}
                  onClick={() => setFormat(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {format === "jpeg" && (
            <div className="option-group">
              <label className="option-label">JPG 质量：{quality}</label>
              <input
                type="range"
                min={30}
                max={100}
                value={quality}
                onChange={(event) => setQuality(Number(event.target.value))}
              />
            </div>
          )}

          <div className="option-group">
            <label className="option-label">调整尺寸</label>
            <div className="segmented">
              {(
                [
                  ["none", "不改"],
                  ["percent", "按百分比"],
                  ["longest", "按最长边"],
                ] as [ResizeMode, string][]
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={resizeMode === value ? "seg active" : "seg"}
                  onClick={() => setResizeMode(value)}
                >

                  {label}
                </button>
              ))}
            </div>
            {resizeMode === "percent" && (
              <div className="inline-input">
                <input
                  type="number"
                  min={1}
                  max={500}
                  value={percent}
                  onChange={(event) => setPercent(Number(event.target.value))}
                />
                <span>%</span>
              </div>
            )}
            {resizeMode === "longest" && (
              <div className="inline-input">
                <input
                  type="number"
                  min={1}
                  max={20000}
                  value={longestEdge}
                  onChange={(event) =>
                    setLongestEdge(Number(event.target.value))
                  }
                />
                <span>像素（仅缩小，不放大）</span>
              </div>
            )}
          </div>

          <div className="tool-row">
            <button
              type="button"
              className="tool-btn primary"
              onClick={run}
              disabled={busy}
            >
              {busy ? "处理中…" : `开始处理（${files.length} 张）`}
            </button>
          </div>
        </section>
      )}

      {summary && (
        <section className="tool-card">
          <h2>处理结果</h2>
          <p className="tool-desc">
            成功 {summary.succeeded.length} 张，失败 {summary.failed.length} 张
          </p>
          <ul className="result-list">
            {summary.succeeded.map((item) => (
              <li key={item.name}>
                <span className="result-name">{item.name}</span>
                <span className="result-meta">
                  {item.width}×{item.height} · {formatBytes(item.originalSize)} →{" "}
                  {formatBytes(item.outputSize)}
                </span>
              </li>
            ))}
          </ul>
          {summary.failed.length > 0 && (
            <ul className="result-list failed">
              {summary.failed.map(([name, reason]) => (
                <li key={name}>
                  <span className="result-name">{name}</span>
                  <span className="result-meta">{reason}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="tool-desc">输出目录：{summary.outputDir}</p>
          <div className="tool-row">
            <button
              type="button"
              className="tool-btn primary"
              onClick={openOutput}
            >
              打开输出文件夹
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
