# 截图模块重构方案（Capture Rebuild）

> 日期：2026-12-17
> 状态：待实施
> 适用范围：Transnap 截图覆盖层（macOS 优先，Windows 同构思路）
> 关联：TECH_ARCHITECTURE.md、edge-shelf-concept.md

## 1. 结论先行

当前截图的四个 P0 问题，根因是同一个：**「全屏冻结」被放在网页合成层里用透明窗口 + 大 canvas 模拟，而不是由原生窗口层保证。** 这在 WKWebView 上是固有脆弱点，无法靠调参根治。

重构核心只有一句话：**把「冻结帧」从网页 canvas 下沉为原生不透明底层，网页只负责交互（遮罩、选区、工具条、标注）。** 这样底层视频无论怎么播放，都被一张不透明的原生静态帧物理遮挡，不可能透出来。

## 2. 问题与根因

| # | 用户现象 | 根因 |
|---|---|---|
| P0-1 | 播放视频时截图，视频仍在播放，没有真正冻结 | 覆盖窗口透明，冻结依赖 3840×2160 的网页 canvas 正确绘制并不透明铺满。大 canvas 的 drawImage 在透明 WKWebView 下会触发合成层失效/透明缝隙，一旦失效就透过窗口看到实时画面 |
| P0-2 | 截图时右侧置物架立刻消失 | start_capture 未隐藏 shelf，但 capture 窗口 level=NSScreenSaverWindowLevel(1000) 远高于 shelf 的 floating level，实时 shelf 被完全盖住；用户预期是 shelf「冻结进静态帧」而非消失 |
| P0-3 | 窗口跟随只跟后面的窗口，前面的不跟随 | get_window_rects 用 xcap 枚举 + 自实现的矩形遮挡减法（covered/subtract），错误假设 xcap 枚举顺序等于 z-order。顺序错乱时前窗被误判「完全遮挡」而过滤 |
| P0-4 | 灰屏后鼠标不是十字、点一下才变；框选时灰屏消失 | 光标靠 CSS + NSCursor.set，窗口 makeKey 时 WKWebView 重置光标，时机不可靠；pointerdown 触发状态机错误导致遮罩卸载 |

## 3. 业界成熟做法（调研结论）

1. **静态帧 + 不透明覆盖窗口是几十年的标准范式。** 系统 screencapture、Snipaste、CleanShot、Shottr、Capso 均为：抓一帧静态图 → 全屏覆盖窗口显示该图 → 所有交互在静态图上进行。
2. **静态截图用 `SCScreenshotManager.captureImage`（macOS 14+）**，直接返回 `CGImage`，比 SCStream 更适合一次性截图；旧的 `CGWindowListCreateImage` 已弃用。
3. **覆盖窗口配置**：`level = NSScreenSaverWindowLevel`，`collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary]`，两者必须同时设置才能在全屏 Space 也可见。
4. **窗口命中用系统层级，不做矩形减法。** `SCWindow` 自带 `windowLayer / frame / isOnScreen / windowID`；命中时在所有包含光标的 onScreen 窗口中取 `windowLayer` 最高者。
5. **光标用原生 NSCursor 持续推送**，系统 screencapture 甚至用私有 CGS* API；普通应用用 NSCursor + tracking area 即可。
6. 开源参考：Capso（github.com/lzhgus/Capso，Swift 原生，CleanShot 架构）、iMCP（mattt/iMCP，SCScreenshotManager 用例）。

## 4. 目标架构

### 4.1 窗口分层（macOS）

覆盖 NSWindow 的 contentView 自下而上分两层：

```
┌─ NSWindow (level=ScreenSaver, canJoinAllSpaces, 透明)
│  ├─ 原生层：NSImageView / CALayer，contents=静态 CGImage，铺满、不透明   ← 新增，负责「冻结」
│  └─ WKWebView (drawsBackground=false，网页透明)
│       └─ React：dim 遮罩、选区边框、尺寸气泡、工具条、标注、放大镜、取色   ← 只负责交互
```

关键性质：

- 原生静态帧**永远不透明、永远铺满**，不依赖网页是否成功绘制。
- 网页 canvas 不再承担「遮挡」职责，仅保留原始像素数据用于放大镜、取色、最终裁剪编码。
- 网页透明处露出底层原生静态帧，视觉上与现在一致，但冻结由系统保证。

### 4.2 抓帧与窗口时序

1. 收到快捷键 → 覆盖窗口 order front（先显示原生静态帧的上一帧或 loading 色）。
2. 后台线程 `SCScreenshotManager.captureImage` 抓当前每个 display 的静态 CGImage（覆盖窗口自身排除，其余窗口含 shelf 全部抓入）。
3. 把 CGImage 直接交给原生 NSImageView 显示（无需网页重画）；同时把 RGBA 存入 CaptureState 供取色/裁剪。
4. emit capture-ready，网页进入 selecting。

### 4.3 窗口检测重构

- 新增后端命令基于 ScreenCaptureKit 枚举，返回 `{ windowID, frame, windowLayer, title, owner }`，仅过滤：本进程、最小化、非 onScreen、系统/辅助进程、极小窗口。
- **删除** Rect::subtract / is_any_part_visible 这套自实现遮挡逻辑及其单测。
- 前端 detectWindow 改为：筛选 frame 包含光标的窗口，按 `windowLayer` 降序（同层按 z-order）取第一个。

### 4.4 置物架冻结

- 抓帧不排除 shelf/edge，使其进入静态帧；覆盖窗口盖住实时 shelf。
- 用户视觉：shelf 停在静态帧里（被 dim 整体压暗，选区中清晰），符合「冻结」预期；截图结束后实时 shelf 恢复。

### 4.5 光标

- 原生层：覆盖窗口 contentView 配 NSTrackingArea，cursorUpdate / mouseMoved 时持续 `NSCursor.crosshairCursor().push()`，离开时 pop。
- CSS cursor: crosshair 仅作兜底。

## 5. 实施步骤

1. **Rust 原生静态帧层**：with_webview 时往 contentView 插入 NSImageView（index 0），WKWebView 置 drawsBackground=false；新增命令把 CGImage 推给该 image view。
2. **抓帧链路**：SCScreenshotManager 的 CGImage 同时送原生层与 CaptureState，去掉网页大 canvas 绘制冻结帧的 effect（保留像素缓存）。
3. **窗口检测**：ScreenCaptureKit 枚举 + windowLayer 命中，删除遮挡减法。
4. **光标**：tracking area + NSCursor 推送。
5. **清理**：移除全部临时诊断 toast/eprintln；前端 tsc、cargo fmt/clippy、全量测试。
6. 真机回归（见第 6 节），通过后同步 BACKLOG 并提交。

## 6. 验收标准（真机）

- 播放视频时按快捷键：画面立即静止在静态帧，看不到任何后续播放帧。
- 置物架在静态帧中可见、被冻结，截图结束后恢复。
- 鼠标移入即十字光标，无需先点击；框选过程遮罩不消失。
- 窗口跟随：前/后窗口都能正确高亮，鼠标下最上层窗口被选中。
- 选区挖空、边框、尺寸气泡、Enter 复制、Esc 取消、标注、取色、放大镜全部正常。
- 多屏独立覆盖，全屏 Space 下可见。
- tsc 零错误、clippy 零警告、全量测试通过、无诊断残留。
