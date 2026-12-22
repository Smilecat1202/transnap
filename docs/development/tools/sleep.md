# 防休眠

> 「咖啡因」工具：演示、下载、长时间任务时阻止系统睡眠或屏幕熄灭，可定时自动恢复。全部调用系统电源 API，不联网。

## 定位与入口

- 工具窗（`#/tools`）的「防休眠」tab，路由 `#/tools/sleep`。
- 设置页「工具箱」里的「防休眠」卡片，点击经 `open_tool` 打开同一窗口。
- 纯本地能力，状态只在内存，重启后断言自然失效。

## 能力

- **两种模式**：保持系统运行（机器不睡，屏幕可正常熄灭）、保持屏幕常亮（显示器也不黑）。
- **时长**：5 / 15 / 30 分钟、1 小时，或无限；定时模式下显示倒计时，到点自动释放。
- 一键开关；运行中修改模式或时长后可「应用新设置」，关闭即立即恢复系统默认睡眠策略。

## 技术要点

- **macOS**：IOKit 电源断言，`PreventUserIdleSystemSleep` / `PreventUserIdleDisplaySleep` 两种类型，经 `IOPMAssertionCreateWithName` 创建、`IOPMAssertionRelease` 按 id 释放，可在任意线程释放。字符串通过 `objc2-foundation` 的 `NSString` 传入，断言标签用英文以保证 FFI 下稳定显示。
- **Windows**：`SetThreadExecutionState` 是线程级状态，故在专用工作线程上调用，通过 channel 接收 acquire/release；`ES_CONTINUOUS | ES_SYSTEM_REQUIRED` 保持系统，显示模式再加 `ES_DISPLAY_REQUIRED`，关闭时只传 `ES_CONTINUOUS`。
- 顶层用单一全局会话（`Mutex<Option<Session>>`）持有平台 guard，配合递增 token；定时线程到点后核对 token 再释放，避免误释放新会话。

## 关键文件

- `src/tools/SleepTool.tsx`：界面、开关与倒计时
- `src-tauri/src/sleep.rs`：全局会话、定时与命令（`prevent_sleep` / `allow_sleep` / `sleep_status`）
- `src-tauri/src/sleep/macos.rs` `src-tauri/src/sleep/windows.rs`：平台电源断言
- 样式：`src/tools/tools.css`（`.sleep-*` 类）

## 状态

- 已在 macOS 构建并用 `pmset -g assertions` 实测：断言类型、计数与名称正确，释放后消失；3 条单测覆盖平台 acquire/release、模式解析与状态结构。
- Windows 端代码已就位，`System_Power` feature 已启用，行为待真机回归。
