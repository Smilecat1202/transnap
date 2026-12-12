import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  estimateStrength,
  generatePassword,
  type PasswordOptions,
} from "./security-utils";

interface FileHashes {
  md5: string;
  sha1: string;
  sha256: string;
  sha512: string;
  size: number;
}

const HASH_ROWS: { key: keyof Omit<FileHashes, "size">; label: string }[] = [
  { key: "md5", label: "MD5" },
  { key: "sha1", label: "SHA-1" },
  { key: "sha256", label: "SHA-256" },
  { key: "sha512", label: "SHA-512" },
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export default function SecurityTool() {
  // Password generator state.
  const [length, setLength] = useState(16);
  const [lower, setLower] = useState(true);
  const [upper, setUpper] = useState(true);
  const [digits, setDigits] = useState(true);
  const [symbols, setSymbols] = useState(true);
  const [excludeAmbiguous, setExcludeAmbiguous] = useState(false);
  const [password, setPassword] = useState("");
  const [pwError, setPwError] = useState("");
  const [notice, setNotice] = useState("");

  // File hashing state.
  const [filePath, setFilePath] = useState("");
  const [hashes, setHashes] = useState<FileHashes | null>(null);
  const [hashing, setHashing] = useState(false);
  const [upperHex, setUpperHex] = useState(false);
  const [hashError, setHashError] = useState("");

  const options: PasswordOptions = {
    length,
    lower,
    upper,
    digits,
    symbols,
    excludeAmbiguous,
  };
  const strength = estimateStrength(options);

  const flash = (message: string) => {
    setNotice(message);
    setTimeout(() => setNotice(""), 1500);
  };

  const regenerate = useCallback((opts: PasswordOptions) => {
    try {
      setPassword(generatePassword(opts));
      setPwError("");
    } catch (e) {
      setPassword("");
      setPwError((e as Error).message);
    }
  }, []);

  useEffect(() => regenerate(options), []); // initial password only

  const copyText = async (text: string) => {
    if (!text) return;
    try {
      await invoke("copy_text_to_clipboard", { text });
      flash("已复制");
    } catch {
      flash("复制失败");
    }
  };

  const pickAndHash = async () => {
    const selected = await open({ multiple: false, title: "选择要校验的文件" });
    if (typeof selected !== "string") return;
    setFilePath(selected);
    setHashes(null);
    setHashError("");
    setHashing(true);
    try {
      setHashes(await invoke<FileHashes>("hash_file", { path: selected }));
    } catch (e) {
      setHashError(`计算失败：${String(e)}`);
    } finally {
      setHashing(false);
    }
  };

  const fileName = filePath.split(/[/\\]/).pop() ?? "";
  const barWidth = Math.min(strength.entropy, 100);

  return (
    <div className="tool-body">
      {/* Password generator */}
      <section className="tool-card">
        <h2>密码生成器</h2>
        <div className="pw-result">
          <code className="pw-text">{password || "—"}</code>
          <div className="pw-result-actions">
            <button type="button" className="tool-btn" onClick={() => regenerate(options)}>
              换一个
            </button>
            <button
              type="button"
              className="tool-btn primary"
              onClick={() => copyText(password)}
              disabled={!password}
            >
              复制
            </button>
          </div>
        </div>

        <div className={`pw-strength-bar ${strength.level}`}>
          <span style={{ width: `${barWidth}%` }} />
        </div>
        <p className="pw-strength-meta">
          强度：{strength.label} · 熵 {strength.entropy} bit
        </p>

        <div className="option-group">
          <label className="option-label">长度：{length}</label>
          <input
            type="range"
            min={4}
            max={128}
            value={length}
            onChange={(e) => setLength(Number(e.target.value))}
          />
        </div>

        <div className="pw-checks">
          {[
            ["小写字母", lower, setLower],
            ["大写字母", upper, setUpper],
            ["数字", digits, setDigits],
            ["符号", symbols, setSymbols],
          ].map(([label, checked, setter]) => (
            <label key={label as string} className="pw-check">
              <input
                type="checkbox"
                checked={checked as boolean}
                onChange={(e) => (setter as (v: boolean) => void)(e.target.checked)}
              />
              <span>{label as string}</span>
            </label>
          ))}
          <label className="pw-check">
            <input
              type="checkbox"
              checked={excludeAmbiguous}
              onChange={(e) => setExcludeAmbiguous(e.target.checked)}
            />
            <span>排除易混字符（l、1、O、0 等）</span>
          </label>
        </div>

        {pwError && <div className="text-error">{pwError}</div>}
      </section>

      {/* File hashing */}
      <section className="tool-card">
        <h2>文件哈希校验</h2>
        <p className="tool-desc">本地计算，文件不会上传。用于校验下载文件的完整性。</p>
        <div className="tool-row">
          <button type="button" className="tool-btn primary" onClick={pickAndHash} disabled={hashing}>
            {hashing ? "计算中…" : "选择文件"}
          </button>
          {fileName && (
            <div className="segmented">
              <button
                type="button"
                className={upperHex ? "seg" : "seg active"}
                onClick={() => setUpperHex(false)}
              >
                小写
              </button>
              <button
                type="button"
                className={upperHex ? "seg active" : "seg"}
                onClick={() => setUpperHex(true)}
              >
                大写
              </button>
            </div>
          )}
        </div>

        {fileName && (
          <p className="hash-file-meta">
            {fileName}
            {hashes && ` · ${formatBytes(hashes.size)}`}
          </p>
        )}

        {hashes && (
          <ul className="hash-list">
            {HASH_ROWS.map((row) => {
              const value = hashes[row.key];
              const shown = upperHex ? value.toUpperCase() : value;
              return (
                <li key={row.key}>
                  <span className="hash-algo">{row.label}</span>
                  <code className="hash-value">{shown}</code>
                  <button type="button" className="link-btn" onClick={() => copyText(shown)}>
                    复制
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {hashError && <div className="text-error">{hashError}</div>}
      </section>

      {notice && <div className="tool-toast">{notice}</div>}
    </div>
  );
}
