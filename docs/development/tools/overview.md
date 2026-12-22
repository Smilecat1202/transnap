# 工具导航与概览

> 早期独立的「概览页」已移除，工具导航收口到设置页「工具箱」与独立工具窗口。本文说明当前的导航结构与工具元数据。

## 当前结构

1. **设置页「工具箱」Tab**：`ToolboxTab` 以卡片网格展示全部工具，元数据由 `src/tools/tool-meta.tsx` 的 `TOOLS` 统一驱动（名称、说明、图标、入口提示）。点击卡片经 `open_tool` 打开对应工具，右侧开关控制该工具入口是否启用；停用的卡片变灰、不可点。
2. **独立工具窗口**：`ToolWindow` 按 hash `#/tool/<key>` 加载单个工具，一次只承载一个工具，Esc 关闭窗口。
3. **托盘菜单**：可直接打开核心工具，与设置页入口共用同一 `open_tool` 分发，受启用/可见门禁约束。

## 工具元数据约定

- 新增工具时在 `tool-meta.tsx` 的 `ToolKey` 与 `TOOLS` 中登记，`ToolboxTab` 与托盘自动获得入口，不在各页面硬编码。
- 快捷键字符串统一用 `src/tools/accelerator.ts` 的 `formatAccelerator` 转成平台符号（macOS 用 ⌘⇧⌥，Windows 用 Ctrl/Shift/Alt），`ShortcutRecorder` 也复用同一模块。

## 关键文件

- `src/tools/tool-meta.tsx`：工具类型与元数据（`ToolKey`、`TOOLS`、`getTool`）
- `src/tools/ToolboxTab.tsx`：设置页工具箱卡片与开关
- `src/tools/ToolWindow.tsx`：按 hash 分发的独立工具窗口
- `src/tools/toolbox.css` `tools.css`：工具箱与工具窗样式

## 状态

- 结构已在 macOS 落地；工具启用/停用与可见性门禁见 `development/README.md` 第 4 节。
