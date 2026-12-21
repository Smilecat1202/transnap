import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import Switch from "../components/Switch";
import { toast } from "../components/toast";
import { TOOLS, type ToolMeta } from "./tool-meta";
import type { AppSettings } from "../capture/types";
import "./toolbox.css";

interface ToolboxTabProps {
  settings: AppSettings;
  onPatch: (changes: Partial<AppSettings>) => void;
  onToggleTool: (key: string) => void;
  isToolEnabled: (key: string) => boolean;
}

function ToolCard({
  tool,
  editing,
  enabled,
  onOpen,
  onToggle,
}: {
  tool: ToolMeta;
  editing: boolean;
  enabled: boolean;
  onOpen: () => void;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className={`toolbox-card${enabled ? "" : " is-off"}`}
      onClick={editing ? onToggle : onOpen}
      aria-label={tool.label}
    >
      <span className="toolbox-card-icon">{tool.icon}</span>
      <span className="toolbox-card-meta">
        <span className="toolbox-card-label">{tool.label}</span>
        <span className="toolbox-card-desc">{tool.desc}</span>
      </span>
      {editing && (
        <span className="toolbox-card-switch">
          <Switch
            checked={enabled}
            onChange={onToggle}
            ariaLabel={`${tool.label}显示开关`}
          />
        </span>
      )}
    </button>
  );
}

export default function ToolboxTab({
  settings,
  onPatch,
  onToggleTool,
  isToolEnabled,
}: ToolboxTabProps) {
  const [editing, setEditing] = useState(false);
  const showAdvanced = settings.showAdvancedTools;

  const open = (key: string) => {
    invoke("open_tool", { tool: key })
      .catch((error) => toast.error(`打开失败：${String(error)}`));
  };

  const core = TOOLS.filter((tool) => !tool.advanced);
  const advanced = TOOLS.filter((tool) => tool.advanced);
  // Outside edit mode, disabled tools hide their entry entirely. Edit mode lists
  // every tool (greyed when disabled) so it can be turned back on.
  const visibleCore = core.filter(
    (tool) => editing || isToolEnabled(tool.key),
  );
  const visibleAdvanced = advanced.filter(
    (tool) => editing || isToolEnabled(tool.key),
  );
  // Editing always reveals the advanced group so hidden tools stay manageable.
  const showAdvancedGroup = showAdvanced || editing;

  return (
    <div className="toolbox">
      <div className="toolbox-bar">
        <div className="toolbox-bar-toggle">
          <Switch
            checked={showAdvanced}
            onChange={(value) => onPatch({ showAdvancedTools: value })}
            ariaLabel="显示高级工具"
          />
          <span className="toolbox-bar-label">显示高级工具</span>
        </div>
        <button
          type="button"
          className="toolbox-edit"
          onClick={() => setEditing((value) => !value)}
        >
          {editing ? "完成" : "编辑"}
        </button>
      </div>

      <div className="toolbox-grid">
        {visibleCore.map((tool) => (
          <ToolCard
            key={tool.key}
            tool={tool}
            editing={editing}
            enabled={isToolEnabled(tool.key)}
            onOpen={() => open(tool.key)}
            onToggle={() => onToggleTool(tool.key)}
          />
        ))}
      </div>

      {showAdvancedGroup && (
        <>
          <h3 className="toolbox-group-title">高级工具</h3>
          <div className="toolbox-grid">
            {visibleAdvanced.map((tool) => (
              <ToolCard
                key={tool.key}
                tool={tool}
                editing={editing}
                enabled={isToolEnabled(tool.key)}
                onOpen={() => open(tool.key)}
                onToggle={() => onToggleTool(tool.key)}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
