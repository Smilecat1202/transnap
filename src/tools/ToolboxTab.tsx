import { invoke } from "@tauri-apps/api/core";
import Switch from "../components/Switch";
import { toast } from "../components/toast";
import { TOOLS, type ToolMeta } from "./tool-meta";
import "./toolbox.css";

interface ToolboxTabProps {
  onToggleTool: (key: string) => void;
  isToolEnabled: (key: string) => boolean;
}

function ToolCard({
  tool,
  enabled,
  onOpen,
  onToggle,
}: {
  tool: ToolMeta;
  enabled: boolean;
  onOpen: () => void;
  onToggle: () => void;
}) {
  return (
    <div className={`toolbox-card${enabled ? "" : " is-off"}`}>
      <button
        type="button"
        className="toolbox-card-main"
        onClick={onOpen}
        aria-label={tool.label}
      >
        <span className="toolbox-card-icon">{tool.icon}</span>
        <span className="toolbox-card-meta">
          <span className="toolbox-card-label">{tool.label}</span>
          <span className="toolbox-card-desc">{tool.desc}</span>
          <span className="toolbox-card-usage">{tool.usage}</span>
        </span>
      </button>
      <span className="toolbox-card-switch">
        <Switch
          checked={enabled}
          onChange={onToggle}
          ariaLabel={`${tool.label}显示开关`}
        />
      </span>
    </div>
  );
}

export default function ToolboxTab({
  onToggleTool,
  isToolEnabled,
}: ToolboxTabProps) {
  const open = (key: string) => {
    invoke("open_tool", { tool: key }).catch((error) =>
      toast.error(`打开失败：${String(error)}`),
    );
  };

  return (
    <div className="toolbox">
      <p className="toolbox-hint">点击卡片打开工具，右侧开关控制入口显示</p>
      <div className="toolbox-grid">
        {TOOLS.map((tool) => (
          <ToolCard
            key={tool.key}
            tool={tool}
            enabled={isToolEnabled(tool.key)}
            onOpen={() => open(tool.key)}
            onToggle={() => onToggleTool(tool.key)}
          />
        ))}
      </div>
    </div>
  );
}
