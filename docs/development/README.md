# Transnap 开发总览

> 面向开发者的入口文档：讲清楚整体架构、窗口与设置界面这个"架子"、目录地图、本地命令和开发节奏。
> 单个工具的细节看 [tools/](./tools/) 下对应文档；发版流程看 [release.md](./release.md)。

## 1. 项目定位

Transnap 是一个**跨平台、本地优先、隐私友好的屏幕效率工具箱**：按下快捷键框选屏幕，再做复制、标注、贴图、取色、识别文字等动作。

- 技术栈：Tauri 2 + Rust（后端）/ React + TypeScript + Vite（前端）
- 平台：macOS、Windows（Linux 后续）
- 许可证：MIT；当前版本 0.1.0，尚未公开发布

## 2. 分层架构

```
前端 webview（React，每个窗口独立加载同一套前端，按 hash 路由区分）
        │  IPC：invoke 命令 + 事件 listen；大帧走自定义协议，不进 JSON
Rust 核心（纯逻辑可单测：抓帧、OCR、配置、存储、剪贴板、二维码、批处理）
        │
平台能力（macOS：ScreenCaptureKit / Vision / NSVisualEffect；Windows：对应原生 API）
```

关键原则：**高频基础能力内置、离线可用**；只有用户主动触发的 AI 类动作才会联网，且只发送必要文本。

## 3. 窗口与路由

所有窗口加载同一个 `index.html`，前端在 `src/main.tsx` 按 `window.location.hash` 决定渲染哪个页面。

| 窗口 label | hash 路由 | 用途 | 生命周期 |
| --- | --- | --- | --- |
| `main` | 无 | 设置 + 工具箱主窗 | 常驻，hide/show |
| `capture-{index}` | `#/capture` | 每块显示器一个截图遮罩 | 启动时预建隐藏，hide/show 复用 |
| `pin-{n}` | `#/pin?id=...` | 贴图钉屏，label 动态生成 | 按需创建，关闭即销毁 |
| `shelf` | `#/shelf` | 屏幕边缘置物架 | 按需创建/复用 |
| `history` | `#/history` | 剪贴板历史记录 | 按需创建/复用 |
| `tools` | `#/tools` | 概览 / 二维码 / 批处理 / 文字识别 / 文本 / 安全 / 防休眠 / 批量重命名工具窗 | 按需创建/复用 |

截图走"每屏一个独立窗口"而不是一个跨屏大窗口，以避开多屏、负坐标、混合 DPI 问题。窗口创建与材质逻辑集中在 `src-tauri/src/lib.rs`。

## 4. 设置界面是整个产品的"架子"

主窗口 `SettingsPage` 是所有工具的统一容器，左侧导航当前九个 tab：

| Tab | 承载内容 |
| --- | --- |
| 通用 | 主题外观、开机自启、权限状态、拨叶笔记集成卡片 |
| 快捷键 | 截屏、历史搜索、纯文本粘贴三类全局热键集中管理 |
| 截图 | 截屏快捷键与截图行为设置 |
| 剪贴板 | 历史搜索、纯文本粘贴、剪贴板监听、边缘触发条 |
| AI 模型 | 服务商预设/自定义配置、API Key 与连接测试 |
| 翻译 | 源/目标语言、译文风格、专业领域、温度与自定义指令 |
| 工具箱 | 各工具的启用/停用开关管理 |
| 高级 | 存储位置、恢复默认设置 |
| 关于 | 品牌信息、仓库/反馈/更新入口、协议与平台 |

约定：**每个工具都在设置界面里有一个归属位置**放它的开关、快捷键和偏好。新增工具时，先在工具箱加入口与开关，再把它的设置项放进对应 tab（或新建 tab）。

工具窗口（`open_tool` 命令分发）当前承载：截图、文字识别、二维码、图片批处理、文本工具、安全工具、防休眠、批量重命名、概览、历史记录、置物架；高级工具默认隐藏，可在工具管理中开启。

## 5. 目录地图

前端（`src/`）：

| 目录 | 内容 |
| --- | --- |
| `capture/` | 截图遮罩、选区、标注器、窗口检测、放大镜、取色与测距 |
| `settings/` | 设置页与快捷键录制组件 |
| `tools/` | 概览 / 二维码 / 批处理 / 文字识别 / 文本 / 安全 / 防休眠 / 批量重命名独立工具窗 |
| `history/` `shelf/` `pin/` | 历史、置物架、贴图窗口 |
| `components/` | 全局 Toast、拨叶集成卡片/按钮、反馈弹窗等通用组件 |
| `theme.ts` `theme.css` | 主题三态（跟随系统/浅色/深色） |

后端（`src-tauri/src/`）：

| 文件 | 职责 |
| --- | --- |
| `lib.rs` | 启动装配、窗口创建、命令注册、材质与主题 |
| `capture.rs` | 屏幕枚举、抓帧（ScreenCaptureKit/xcap）、帧协议、窗口矩形 |
| `ocr.rs` + `ocr/` | 原生 OCR 抽象与分端实现 |
| `config.rs` | 设置结构与持久化（`settings.json`） |
| `store.rs` | 统一条目库（文本/图片） |
| `clipboard_watch.rs` `paste.rs` | 剪贴板监听、纯文本粘贴 |
| `pin.rs` | 贴图钉屏 |
| `qr.rs` `batch.rs` | 二维码、图片批处理 |
| `hashing.rs` | 文件流式哈希（MD5/SHA-1/SHA-256/SHA-512） |
| `secrets.rs` | API Key 经本地加密保险库保存（AES-256-GCM），不落地明文 |
| `boyenote.rs` `feedback.rs` | 拨叶笔记本地集成、应用内反馈提交，详见 [integrations/boyenote.md](./integrations/boyenote.md) |
| `tray.rs` | 系统托盘与主窗调度 |

## 6. 本地开发命令

```bash
pnpm install
pnpm tauri dev          # 完整开发模式（同时起前端与 Tauri）
```

单独使用时：

```bash
pnpm build              # 前端类型检查 + 构建
cd src-tauri
cargo test              # Rust 测试
cargo fmt               # 格式化
cargo clippy            # 静态检查
```

调试期也可分开跑：先 `pnpm dev`（Vite，端口 1420），再直接运行 `src-tauri/target/debug/transnap`。

> **不起 dev server 直接运行裸二进制时**，必须带 `custom-protocol` 特性构建：
> `cargo build --features custom-protocol`。否则 Tauri 保持 dev 配置，webview 会去加载无服务的 `localhost:1420`，窗口因连接失败而空白。clippy/test 同理带上该特性，与实际运行方式一致。

## 7. 开发节奏与约定

1. **按小工具迭代**：一次聚焦一个工具，做完验证再进入下一个；截图工具已收尾，当前按 BACKLOG 依次推进工具箱小工具。
2. **一个工具一份文档**：在 `tools/` 下维护，写清入口、设置项、关键文件、状态与待办；工具演进时同步更新，不另起散落文档。
3. **改动验证后立即同步状态**：更新需求台账（`docs/BACKLOG.md`）与对应文档，不留陈旧描述。
4. **每轮改动跑回归**：`pnpm build`、`cargo fmt`、`cargo clippy`、`cargo test`。
5. 临时调试代码（如 `eval` 注入、自动 effect）在验证完成后立即删除，不进入提交。

## 8. 工具文档索引

- [工具概览页](./tools/overview.md)（工具窗首页）
- [截图工具](./tools/capture.md)（当前重点）
- [文字识别 OCR](./tools/ocr.md)
- [文本工具](./tools/text.md)
- [安全工具](./tools/security.md)
- [防休眠](./tools/sleep.md)
- [批量重命名](./tools/rename.md)
- [剪贴板与纯文本粘贴](./tools/clipboard.md)
- [贴图钉屏](./tools/pin.md)
- [屏幕置物架](./tools/shelf.md)
- [二维码](./tools/qr.md)
- [图片批处理](./tools/batch.md)
- [拨叶笔记集成](./integrations/boyenote.md)（含应用内反馈）
