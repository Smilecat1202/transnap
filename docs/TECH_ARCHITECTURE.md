# Transnap 技术架构评估与框架

> 状态：技术调研结论 + 新框架设计，方案 A 已落地（落地状态见 7.1）
> 日期：2026-12-11
> 适用范围：Transnap（macOS / Windows 跨平台开源截图效率工具，MIT，Rust 技术栈）

---

## 1. 结论先行（TL;DR）

1. **语言选 Rust 是对的，不需要换语言，也不需要换 C++/C#。** 性能、内存安全、跨平台、原生 API 绑定、开源工具生态都成立。
2. **当前体验崩，不是 Tauri 的锅，而是用法错了。** 本机实测：快捷键回调里把两张 4K 整屏图做 PNG 编码，单这一步就耗时约 **6 秒**；再叠加每次新建 webview（冷启动约 1 秒）和 5MB 大图走 IPC，必然出现"按了没反应、几秒后才冻结、只冻一个屏"。
3. **推荐方案：保留 Tauri 2 + Rust，重做截图交互层**，核心四件事——
   - 常驻后台 + 窗口**预热**（hide/show，而不是每次新建）；
   - 冻结帧在内存里保留**原始像素/纹理，不编码整屏 PNG**，只在最终选区（小图）才编码；
   - **每块显示器一个独立窗口**，放弃"一个跨屏大窗口"，天然解决多屏、负坐标、混合 DPI；
   - macOS 截图从已弃用的 `CGWindowListCreateImage` 升级到 **ScreenCaptureKit**，Windows 用 Graphics Capture / BitBlt。
4. 现有纯 Rust 后端（OCR、翻译、剪贴板、置物架、AI 解释、配置）**全部可保留**；前端页面大部分可复用；主要重写的是截图遮罩这一层。

---

## 2. 主流产品到底怎么实现

| 产品 | 语言 / 框架 | 截图与绘制 | 热键 / 进程 | 关键特征 |
|---|---|---|---|---|
| **Snipaste** | C++ + Qt5 | GDI+ / DirectX 11 / DWM / DirectComposition；贴图用系统级分层窗口（`WS_EX_LAYERED`） | `RegisterHotKey`，常驻内存 <30MB、CPU 近零、亚毫秒响应 | 轻、快、贴图强 |
| **Flameshot** | C++ + Qt5 + CMake | `ScreenGrabber`（grabEntireDesktop/grabScreen/desktopGeometry），原生多屏 | 常驻 + 热键 | 开源；源码明确 macOS"一个应用不能同时显示在多屏"，故 Mac 只截当前屏 |
| **ShareX** | C# .NET（4.8→9，self-contained） | GDI+ `CopyFromScreen`/`BitBlt`；无边框透明窗体 + `SetLayeredWindowAttributes`；新编辑器用 **Avalonia** 重写 | 常驻 + 热键 | 功能最全的 Windows 工具 |
| **PixPin** | 公司化（深度图景），Win/Mac | 专注图像处理/计算机视觉，3.0 接入大模型；提供 .NET 8 SDK | 常驻 + 热键 | 贴图 + AI 路线和我们最像 |
| **quikscope**（Rust 原生标杆） | **Rust + GPUI**（Zed 的 GPU UI 框架） | 常驻 **daemon** 预热显示连接/捕获缓冲/GPU；2560×1440 抓帧约 **15ms**、PNG 编码 +22ms、编辑器首帧约 **5ms** | daemon + IPC | 模块化 capture/config/daemon/export/geom/ipc/platform/render/ui |
| **微信 / QQ 截图** | 各端原生 | 系统原生抓帧 + 原生覆盖层绘制 | 主进程内常驻模块 | 框选后工具条、原位 OCR/翻译体验的事实标准 |

### 它们的四个共性（也是我们要对齐的"标准答案"）

1. **常驻后台进程（daemon），热键是"唤醒"而不是"启动"。** 没有任何一款在按下热键时才去初始化 UI。
2. **截图用系统原生 API 直接拿一帧原始像素，不做任何编码压缩。** 编码只发生在用户最终要保存/复制/导出的那一小块。
3. **选区、遮罩、标注用 GPU 或原生绘制直接覆盖在冻结帧上**，不依赖重型文档引擎。
4. **平台差异用一个抽象层（platform trait）隔离**，核心逻辑与平台 API 解耦。

---

## 3. 我们的性能根因（本机实测）

在双 4K Retina（每屏逻辑 1920×1080、物理 3840×2160）上跑独立探针，单测各环节耗时：

| 环节 | 实测耗时 | 说明 |
|---|---|---|
| 枚举显示器 | 0.004–32 ms | 不是瓶颈 |
| 单屏 `capture_image` 抓帧 | 约 250–310 ms / 屏 | 已弃用 API，偏慢但可接受 |
| **单屏整屏 PNG 编码** | **约 2.9–5.3 秒 / 屏** | **致命瓶颈，两屏合计约 6 秒** |
| 单张 PNG 体积 | 约 5 MB | 还要走 IPC 传给前端 |
| 全程 | **6.3–8.7 秒** | 与真机"几秒后才冻结"完全吻合 |

### 问题清单（按严重程度）

1. **整屏 PNG 编码约 6 秒（致命）。** 冻结画面根本不需要编码——内存里保留原始帧即可，只有最终选区小图才需要 PNG。
2. **重活全在快捷键回调里串行、同步执行。** 抓帧→编码→建窗口→IPC→前端渲染，一条阻塞链，期间界面无任何反馈。
3. **每次快捷键都新建 webview 窗口。** 冷启动要拉起 WebKit XPC、加载 HTML/JS、跑 React、首帧绘制，约 1 秒级。
4. **5MB 大图走 IPC。** 大字节 JSON 序列化 + 传输开销大。
5. **xcap 0.10 在 macOS 用已弃用的 `CGWindowListCreateImage`**，非现代最快路径。
6. **一个覆盖虚拟桌面并集的大窗口 + 负坐标。** 跨屏窗口在多屏归属、透明合成、混合 DPI 上都脆弱，是"只冻一个屏"的直接原因。

---

## 4. 语言 / 框架选型评估

### 4.1 Rust 对不对——对

- 截图/热键/窗口/剪贴板都有成熟绑定（`objc2`、`windows`、`xcap`、`arboard`、`global-hotkey` 等）；
- 零成本抽象 + 无 GC，适合常驻、低延迟、小内存的后台工具；
- 单一语言覆盖前后端与双端，独立开发者维护成本低；
- 开源工具链（cargo、CI、交叉编译）友好，便于社区协作与跨平台构建。

### 4.2 三个候选方案

| 方案 | 描述 | 优点 | 缺点 | 结论 |
|---|---|---|---|---|
| **A. 修正后的 Tauri 2** | 保留 Tauri，重做截图层：daemon 预热、每屏一窗口、帧不编码、raw IPC、ScreenCaptureKit | 后端纯逻辑全保留、前端复用、开发快、UI 精致、跨平台一致 | 全屏透明 webview 比原生分层窗口重；实时合成受 webview 约束 | **推荐** |
| **B. Rust 原生 GPU UI** | 用 egui（稳）/ GPUI（强但 pre-1.0）/ wgpu 自绘遮罩与标注 | 关键路径完全可控、最轻最快、内存小 | 前端全部重写；UI 精致度靠手工；GPUI 不稳定、文档弱 | 作为 A 的下沉备选 |
| **C. Qt(C++) 或 Avalonia(C#)** | 对标 Snipaste/ShareX | 成熟、性能好 | 换语言、现有代码作废、与 Rust 栈不符 | 不推荐 |

### 4.3 推荐与退路

- **主走方案 A。** 它能在保留绝大部分投入的前提下，把热键响应做到亚秒级、多屏可靠，符合独立开发者"快速做出完整能打的开源产品"的目标。
- **保留 B 作为局部退路（混合渲染）：** 若 A 修正后，全屏透明 webview 在遮罩/实时绘制上仍不达标，就把"遮罩 + 选区 + 标注"这一层下沉到原生 GPU（优先 **egui**，稳定 1.x；不建议用尚未稳定的 GPUI 做要长期维护的开源项目），webview 只负责设置、结果面板等非实时界面。
- 不建议整体推倒重写，也不建议换语言。

---

## 5. 新技术框架（分层架构）

### 5.1 分层

```
┌─────────────────────────────────────────────────────────┐
│ L2 交互层 UI（Tauri webview，预热窗口）                    │
│   遮罩/选区/工具条 · 标注 · 结果/原位翻译 · 设置 · 置物架  │
├─────────────────────────────────────────────────────────┤
│ IPC 边界：raw payload / 自定义协议，帧数据不进 JSON         │
├─────────────────────────────────────────────────────────┤
│ L1 核心引擎 core（纯 Rust，与平台/UI 解耦，可单测）          │
│   帧缓冲 · 选区几何 · 标注文档模型 · OCR · 翻译 ·          │
│   剪贴板 · 置物架/条目库 · AI 解释 · 配置                  │
├─────────────────────────────────────────────────────────┤
│ L0 平台层 platform（trait 抽象，分端实现）                  │
│   抓帧(ScreenCaptureKit / Graphics Capture) · 热键 ·       │
│   窗口 · 显示器枚举 · 坐标/DPI                             │
└─────────────────────────────────────────────────────────┘
```

### 5.2 关键设计决策

1. **常驻 daemon + 预热。** 应用启动即创建并隐藏各窗口，热键只做 `show()`；关闭走 `hide()` 而非销毁。对标数据：预热后 Tauri 唤起 API 时间约 15µs，用户感知即时。
2. **帧不编码。** 抓到的原始 RGBA 帧留在原生内存/GPU 纹理；前端通过纹理句柄或自定义协议直接显示。只有用户确认选区后，才裁剪并编码那一小块（小图 PNG 编码约毫秒级，对标 quikscope 22ms）。
3. **每屏一个窗口。** 为每个显示器各建一个全屏、独立、透明的预热窗口，各自渲染本屏冻结帧与蒙版。窗口定位在各自显示器原点，彻底避开跨屏窗口、负坐标定位、混合 DPI 三大坑。跨屏拖拽选区作为后续边界场景，用全局坐标在窗口间协调。
4. **统一坐标体系。** 引擎内部统一用**物理像素**，原点为主屏左上角，左侧副屏允许负坐标；仅在与 webview/OS 交互时按各屏 `scale_factor` 换算。关系：`physical = logical × scale`。
5. **先反馈、后抓帧。** 热键触发后立即显示预热遮罩（先给视觉响应，目标 <50ms），抓帧在后台就绪后无缝替换，避免"按了没反应"。
6. **现代截图 API。** macOS 用 ScreenCaptureKit（`SCScreenshotManager.captureImage` + `SCContentFilter` 按 display 过滤，14+）；Windows 用 Graphics Capture API，BitBlt 作为兼容回退。
7. **平台差异收敛到 trait。** `platform` 模块定义 `ScreenSource` / `HotkeyManager` / `WindowController` 等 trait，macOS、Windows 各自实现，core 与 UI 不直接碰平台 API。

### 5.3 目标性能指标（对标 quikscope / Snipaste）

| 指标 | 目标 |
|---|---|
| 热键 → 遮罩出现（视觉反馈） | < 50 ms |
| 单屏抓帧就绪 | < 50 ms（现代 API） |
| 选区确认 → 小图编码 | < 30 ms |
| Esc 取消 | 即时、无残留进程/窗口 |
| 多屏 | 每屏独立可用，互不阻塞 |
| 常驻内存 | 显著低于当前 webview 冷启动水平 |

---

## 6. 建议模块划分（目录骨架，非实现）

```
src-tauri/src/
├── main.rs / lib.rs            # 应用启动、daemon 生命周期、插件装配
├── platform/                   # L0：平台抽象 + 分端实现
│   ├── mod.rs                  #   trait 定义（ScreenSource/Hotkey/Window）
│   ├── macos/                  #   ScreenCaptureKit、热键、窗口、坐标
│   └── windows/                #   Graphics Capture、热键、窗口、坐标
├── core/                       # L1：纯 Rust 引擎（可单测，无 UI 依赖）
│   ├── frame.rs                #   原始帧/纹理缓冲（不编码）
│   ├── geometry.rs             #   选区几何、物理/逻辑坐标换算
│   ├── annotation.rs           #   标注文档模型
│   ├── ocr/                    #   Vision / Media.Ocr（现有，保留）
│   ├── translate.rs            #   翻译（现有，保留）
│   ├── clipboard.rs            #   剪贴板监听（现有，保留）
│   ├── shelf.rs                #   置物架/条目库（现有，保留）
│   ├── explain.rs              #   AI 解释（现有，保留）
│   └── config.rs               #   配置（现有，保留）
└── ipc.rs                      # raw payload / 自定义协议命令边界
```

---

## 7. 迁移路径（从现有代码到新框架）

| 现有资产 | 处置 |
|---|---|
| `ocr/`、`translate.rs`、`clipboard_watch.rs`、`explain.rs`、`store.rs`、`config.rs`、`secrets.rs` | **保留**，迁入 `core/`，去掉对 Tauri 窗口的直接依赖 |
| 前端设置、结果面板、置物架、历史、贴图页面 | **复用**，按新 IPC 边界微调 |
| `capture.rs` 的冻结/PNG 逻辑、单个跨屏 capture 窗口 | **重写**：帧不编码、每屏一窗口、预热 |
| 截图底层 xcap 调用 | **替换**：macOS 改 ScreenCaptureKit，Windows 改 Graphics Capture |
| 托盘、开机自启 | 保留，对接 daemon 生命周期 |

建议顺序（先骨架后实现，本阶段先不写业务逻辑）：
1. 搭 `platform` trait 与空实现、`core` 模块骨架，保证编译通过；
2. 落地 daemon 预热 + 每屏一窗口 + 先反馈后抓帧；
3. 接入 ScreenCaptureKit 原始帧（不编码）；
4. 再迁回选区、工具条、标注，最后接 OCR/翻译等 AI 能力。

### 7.1 落地状态（实测）

方案 A 已落地并通过真机回归，当前状态：

- **常驻 daemon + 窗口预热**：capture 窗口在 setup 阶段预建并隐藏，热键时仅 show/hide，不再每次冷启动 webview。
- **先反馈后抓帧**：热键回调先立即 show 遮罩（前端绘制不透明 loading 蒙版），后台线程抓帧，完成后经 `capture-ready` 事件无缝替换。用 CGEvent 直接按键（排除 osascript 冷启动开销）实测**热键→遮罩仅 58ms**，Esc→退出约 310ms；早期含 osascript 开销的端到端测量为 198ms（基线 1282ms）。
- **原始 RGBA 不编码**：帧经 `transnap-frame` 自定义协议直传，单屏 3840×2160×4 字节，无 PNG 编码，协议响应带 CORS 头。
- **每屏一窗口 + 高层级**：窗口设 `NSScreenSaverWindowLevel(1000)` 盖住菜单栏/Dock，配合 presentationOptions 与十字光标。
- **可靠性加固**：框选/标注改 Pointer Events + setPointerCapture（拖出窗口松开不丢事件）、坐标 clamp、编码代际防竞态、代际看门狗（10s 无帧 / 120s 超时强制退出）。
- **单实例保护**：`tauri-plugin-single-instance` 最先注册，重复启动的新进程立即退出并把现有主窗口置前，杜绝多进程抢占同一全局快捷键。
- **AI 后置、不自动打扰**：框选后只静默落盘 PNG 并显示工具条，不再同步跑 OCR、不再自动弹出置物架；OCR/翻译/解释命令与置物架、托盘入口均保留，待基础截图稳定后按需触发。
- **复制路径统一**：标注编辑器、置物架、历史窗口的图片复制全部走 Rust 后端 `copy_png_to_clipboard`（arboard），不再依赖 `navigator.clipboard` 图片写入在 WKWebView 异步回调里可能脱离手势、支持不稳的问题。
- **macOS 抓帧升级 ScreenCaptureKit**：用 `SCScreenshotManager.capture_image` 一次性截图（macOS 14+），按 CGDirectDisplayID 精确匹配显示器；`SCShareableContent` 进程级缓存（约 65ms 的查询只在首跑与显示器热插拔时执行，匹配不到 display id 自动重查），xcap/CGWindowList 路径保留为自动回退。实测双 4K 抓帧从 xcap 的 **540ms 降至约 140ms**（缓存命中，约 3.8 倍）；单屏 `capture_image` 约 32–40ms、CGImage→RGBA 渲染约 22ms（33MB 底层搬运，接近极限）。
- **Swift 构建兼容**：screencapturekit 含 Swift bridge，在仅装 Command Line Tools（无 Xcode.app）的环境下，其 build.rs 硬编码的 Xcode Toolchains 路径会失效，导致链接期缺兼容库、运行期缺 `libswift_Concurrency`。由 transnap 的 `build.rs` 动态检测开发者目录，在 CLT 与 Xcode 两套布局中选实际存在者，补链 Swift 兼容静态库并写入 rpath。
- **待办**：Windows 端 Graphics Capture 抓帧与双端真机回归。

---

## 8. 风险与待确认

- **ScreenCaptureKit 权限**：首次需屏幕录制授权，属系统前台弹窗，按既定分工由用户手动确认。
- **每屏 webview 的资源占用**：多屏各一个 webview 进程会增加内存，需实测；若超预期则触发方案 B 的原生下沉。
- **跨屏拖拽选区**：首版可先保证单屏内完整体验，跨屏选区作为后续迭代。
- **Windows 运行时**：OCR/翻译/自启等目前仅在 Mac 验证，需在 Windows 笔记本真机回归。
- **GPUI 不进首版**：pre-1.0、API 变动大，不用于需长期维护的开源项目；原生下沉优先 egui。

---

## 参考来源

- Tauri 预热与性能（冷启动 ~1s、预热后 ~15µs）：https://tinyforge.store/blog/tauri-prewarm-performance/
- Tauri 2 IPC Raw Payloads：https://v2.tauri.app/fr/blog/tauri-20/
- quikscope（Rust + GPUI，15ms 抓帧）：https://crates.io/crates/quikscope/0.2.0 ；https://docs.rs/quikscope/0.1.0/quikscope/
- Flameshot 架构与多屏说明：https://flameshot.org/docs/dev/
- Snipaste（C++/Qt、DirectX、分层窗口）：https://wenku.csdn.net/doc/1x3syt8hw5
- ShareX（.NET 9 / Avalonia）：https://getsharex.com/changelog ；https://txtmix.com/posts/tech/sharex-screen-capture-windows-tool-guide/
- Avalonia Native AOT 冷启动 <200ms：https://www.cnblogs.com/luojin765/p/20385046
- ScreenCaptureKit 替代弃用 API：https://ampcode.com/threads/T-019dbc52-0677-748e-8ad3-749a07269796 ；https://screenshotneo.com/blog/take-desktop-screenshots-swift/
- 负坐标 / 物理像素与 DPI 痛点：https://www.cnblogs.com/YAOVIC ；https://lain-lab.com/posts/rust-02-shotkey-screenshot/
- Rust GUI 框架对比：https://www.rustlang.com.br/blog/rust-gui-2026/
