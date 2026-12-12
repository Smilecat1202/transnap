import { useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { toast } from "../components/toast";
import {
  buildPreviews,
  type RenameOptions,
  type RenamePreview,
} from "./rename-utils";

interface RenameResult {
  succeeded: [string, string][];
  failed: [string, string][];
}

function baseName(path: string): string {
  const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return path.slice(slash + 1);
}

export default function RenameTool() {
  const [paths, setPaths] = useState<string[]>([]);
  const [options, setOptions] = useState<RenameOptions>({
    find: "",
    replace: "",
    useRegex: false,
    matchCase: true,
    caseMode: "none",
    useNumber: false,
    numberStart: 1,
    numberDigits: 2,
    numberSeparator: "_",
    includeExtension: false,
  });
  const [ruleError, setRuleError] = useState("");
  const [running, setRunning] = useState(false);

  const pick = async () => {
    const selected = await open({ multiple: true, title: "选择要重命名的文件" });
    if (Array.isArray(selected)) {
      setPaths((prev) => [...new Set([...prev, ...selected])]);
    }
  };

  const set = <K extends keyof RenameOptions>(key: K, value: RenameOptions[K]) =>
    setOptions((prev) => ({ ...prev, [key]: value }));

  // Build previews defensively: a bad regex must surface as an inline error.
  const previews: RenamePreview[] = useMemo(() => {
    if (paths.length === 0) return [];
    try {
      const result = buildPreviews(paths, options);
      setRuleError("");
      return result;
    } catch (error) {
      setRuleError((error as Error).message);
      return [];
    }
  }, [paths, options]);

  const hasChanges = previews.some((p) => p.changed);
  const hasConflict = previews.some((p) => p.conflict);
  const canRun = hasChanges && !hasConflict && !ruleError;

  const run = async () => {
    if (!canRun) return;
    setRunning(true);
    try {
      const entries = previews
        .filter((p) => p.changed)
        .map((p) => ({ path: p.original, new_path: p.renamed }));
      const result = await invoke<RenameResult>("rename_files", { entries });
      if (result.failed.length > 0) {
        toast.error(`成功 ${result.succeeded.length} 个，失败 ${result.failed.length} 个`);
      } else {
        toast.success(`已重命名 ${result.succeeded.length} 个文件`);
      }
      setPaths([]);
    } catch (error) {
      toast.error(`重命名失败：${String(error)}`);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="tool-body">
      <section className="tool-card">
        <h2>选择文件</h2>
        <div className="tool-row" style={{ marginTop: 0 }}>
          <button type="button" className="tool-btn primary" onClick={pick}>
            添加文件
          </button>
          {paths.length > 0 && (
            <button type="button" className="tool-btn" onClick={() => setPaths([])}>
              清空（{paths.length}）
            </button>
          )}
        </div>
      </section>

      {paths.length > 0 && (
        <section className="tool-card">
          <h2>重命名规则</h2>

          <div className="rename-fields">
            <input
              className="tool-input"
              placeholder="查找内容"
              value={options.find}
              onChange={(e) => set("find", e.target.value)}
            />
            <input
              className="tool-input"
              placeholder="替换为"
              value={options.replace}
              onChange={(e) => set("replace", e.target.value)}
            />
          </div>

          <div className="pw-checks">
            <label className="pw-check">
              <input
                type="checkbox"
                checked={options.useRegex}
                onChange={(e) => set("useRegex", e.target.checked)}
              />
              <span>正则表达式</span>
            </label>
            <label className="pw-check">
              <input
                type="checkbox"
                checked={options.matchCase}
                onChange={(e) => set("matchCase", e.target.checked)}
              />
              <span>区分大小写</span>
            </label>
            <label className="pw-check">
              <input
                type="checkbox"
                checked={options.includeExtension}
                onChange={(e) => set("includeExtension", e.target.checked)}
              />
              <span>同时处理扩展名</span>
            </label>
          </div>

          <div className="option-group">
            <label className="option-label">大小写</label>
            <div className="segmented">
              {([["none", "不改"], ["upper", "大写"], ["lower", "小写"]] as const).map(
                ([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    className={options.caseMode === value ? "seg active" : "seg"}
                    onClick={() => set("caseMode", value)}
                  >
                    {label}
                  </button>
                ),
              )}
            </div>
          </div>

          <div className="option-group">
            <label className="pw-check" style={{ marginBottom: 10 }}>
              <input
                type="checkbox"
                checked={options.useNumber}
                onChange={(e) => set("useNumber", e.target.checked)}
              />
              <span>追加序号</span>
            </label>
            {options.useNumber && (
              <div className="rename-number">
                <label>
                  起始
                  <input
                    type="number"
                    min={0}
                    value={options.numberStart}
                    onChange={(e) => set("numberStart", Number(e.target.value))}
                  />
                </label>
                <label>
                  位数
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={options.numberDigits}
                    onChange={(e) => set("numberDigits", Number(e.target.value))}
                  />
                </label>
                <label>
                  分隔符
                  <input
                    value={options.numberSeparator}
                    onChange={(e) => set("numberSeparator", e.target.value)}
                  />
                </label>
              </div>
            )}
          </div>

          {ruleError && <div className="text-error">{ruleError}</div>}
        </section>
      )}

      {previews.length > 0 && (
        <section className="tool-card">
          <h2>预览</h2>
          <ul className="rename-preview-list">
            {previews.map((p) => (
              <li
                key={p.original}
                className={p.conflict ? "bad" : p.changed ? "" : "unchanged"}
              >
                <span className="rename-old">{baseName(p.original)}</span>
                <span className="rename-arrow">→</span>
                <span className="rename-new">{baseName(p.renamed)}</span>
                {p.conflict && <span className="rename-flag">重名冲突</span>}
              </li>
            ))}
          </ul>
          {hasConflict && <div className="text-error">存在重名冲突，请调整规则</div>}
          <div className="tool-row">
            <button type="button" className="tool-btn primary" onClick={run} disabled={!canRun || running}>
              {running ? "处理中…" : `执行重命名（${previews.filter((p) => p.changed).length} 个）`}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
