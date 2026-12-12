# 屏幕置物架

> 停靠在屏幕右缘的窄条，把截图和片段以卡片形式收纳，随时复制或移除。

## 定位与入口

- 从工具箱「置物架」进入，也可通过托盘/命令切换显隐；已存在时直接 show 复用，不重复创建。
- 窗口停靠主屏右缘，宽 200、高度约屏幕 82%，无边框、透明、置顶、不占任务栏、不可调整大小。

## 能力

- 文本与图片统一为卡片，图片显示缩略图，文本显示摘要。
- 单击卡片复制，双击移除；星标可置顶保留。
- 顶部可拖动、可隐藏；空状态给出操作提示。
- 数据复用统一条目库，与历史记录同源。

## 关键文件

- 后端：`src-tauri/src/lib.rs`（`open_shelf_window`、`toggle_shelf`）、`store.rs`
- 前端：`src/shelf/ShelfWindow.tsx`
- 命令：`list_items`、`set_item_pinned`、`delete_item`、`copy_png_to_clipboard`、`copy_text_to_clipboard`

## 状态

- 能力已在 macOS 可用；窗口位置按主屏计算，多屏与 Windows 端待真机回归。
