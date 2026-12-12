# 文字识别 OCR

> 用系统原生引擎离线提取图片中的文字，结果可直接复制。

## 定位与入口

- 只想要图里的文字、不需要翻译时使用；全程离线、无模型下载。
- 两个入口：
  - 截图工具条的「提取文字」，对当前选区识别；
  - 工具窗（`#/tools`）的「文字识别」tab，选择本地图片识别。

## 能力与设置

- 输出按从上到下、从左到右排序的可编辑文本，支持一键复制。
- 识别不到文字时给出提示并返回，不产生空结果。
- 无独立设置项；引擎随系统能力，复用截图流程。

## 关键文件

- 后端：`src-tauri/src/ocr.rs` 及 `ocr/macos.rs`（Vision）、`ocr/windows.rs`（Windows.Media.Ocr）
- 命令：`recognize_text`
- 前端：`src/tools/OcrTool.tsx`；截图内的识别逻辑在 `src/capture/CaptureOverlay.tsx`

## 状态与待办

- macOS 已验证中英文混合识别；Windows 端待真机回归。
