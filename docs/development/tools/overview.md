# 工具概览页（F30）

工具窗的默认首页，把全局快捷键、截图界面按键和所有小工具集中到一个页面，既是速查卡也是导航入口。纯前端，无特殊权限。

## 定位

- 工具数量增多后，需要一个地方快速查看「按什么键、能做什么」。
- 打开工具窗默认落在概览；点击小工具卡片可直接跳到对应 tab。

## 结构

组件：`src/tools/OverviewTool.tsx`，样式在 `tools.css` 的 `overview-*`，路由 `#/tools/overview`。

1. **全局快捷键**：通过 `get_settings` 读取用户当前配置的截图、剪贴板历史、纯文本粘贴三个快捷键；纯文本粘贴被关闭时按键置灰。
2. **截图界面**：列出截图状态下的按键（Esc、回车、Tab、方向键、取色相关）与鼠标操作（双击、右键）。
3. **小工具**：两列卡片网格，每个工具一句话说明，点击切换到该工具 tab。

## 复用与约定

- 快捷键字符串统一用 `src/tools/accelerator.ts` 的 `formatAccelerator` 转成平台符号（macOS 用 ⌘⇧⌥，Windows 用 Ctrl/Shift/Alt），`ShortcutRecorder` 也复用同一模块。
- 中文占位（如「方向键」）不在映射表中，会原样显示，用于表达成组按键。

## 顺带修复：类名冲突

`settings.css` 原有一个 `.tool-card`（设置页工具箱入口，flex 横排）与 `tools.css` 的 `.tool-card`（工具内容卡片，block 竖排）同名。CSS 全局合并后，flex 规则覆盖了工具窗的所有内容卡片，导致标题被挤到左侧垂直居中。

修复方式：把设置页入口相关类重命名为 `.tool-entry` / `.tool-entry-icon` / `.tool-entry-text` / `.tool-entry-title` / `.tool-entry-desc`，工具内容卡片继续用 `.tool-card`，两者不再冲突。

## 验证

- `pnpm build` 通过；vite dev 下在浏览器实测三种卡片布局正常、标题置顶、两列网格对齐。
- 全局快捷键的真实取值与点击跳转待真机确认。
