# Transnap 项目规划书

> Transnap = Translate + Snap。开源、跨平台、隐私友好的屏幕效率工具箱。
> 最后更新：2026-12-12

> **演进说明（先读）**：本文是项目立项时的早期规划，作为决策背景保留；部分内容已被后续实现更新，日常开发以[开发总览](development/README.md)为准。主要变化：
> - 定位已从单一「截屏翻译工具」扩展为「屏幕效率工具箱」，截图、OCR、剪贴板、贴图、置物架、二维码、批处理等按小工具组织，翻译只是其中之一。
> - 屏幕捕获在 macOS 上主用 ScreenCaptureKit，xcap 作为回退（见第 3 节）。
> - 第 5 节目录结构为立项时的设想，与当前实际目录不同，真实结构看[开发总览的目录地图](development/README.md)。
> - 发版步骤与 CI/Release 以[发版流程](development/release.md)为准。

## 1. 项目定位

一句话介绍：**按下快捷键框选屏幕区域，自动识别其中文字并给出 AI 译文，全程不离开当前窗口。**

- 目标用户：阅读外文文档/论文、玩外文游戏、看外文软件界面与菜单的用户
- 平台：macOS、Windows（Linux 列入后续）
- 形态：开源桌面应用，托管于 GitHub
- 差异化：
  1. 开源可审计，截图默认不出本机，仅在用户配置后调用其指定的 AI 接口
  2. OCR 优先使用系统原生能力，离线可用、零成本
  3. 安装包轻量（Tauri 而非 Electron），常驻内存占用低
  4. AI 接口开放：兼容 OpenAI 协议，可接国产模型、代理网关或本地 Ollama

## 2. MVP 功能范围（v0.1）

| 模块 | 功能 | 说明 |
| --- | --- | --- |
| 全局快捷键 | 一键唤起区域截屏 | 默认快捷键可自定义，开机自启可选 |
| 区域截屏 | 全屏遮罩 + 鼠标框选 | 支持多显示器、高 DPI；Esc 取消 |
| 文字识别 | 对截图做 OCR | 优先系统原生 OCR，离线执行 |
| AI 翻译 | 原文送翻译模型，返回译文 | 用户自带 API Key，支持自定义 endpoint |
| 结果浮窗 | 原文/译文对照展示 | 支持一键复制译文、重新翻译、切换目标语言 |
| 托盘与设置 | 托盘菜单 + 设置窗口 | 快捷键、API Key、源语言/目标语言、开机自启 |

明确不做（v0.1 之外）：滚动截屏、贴图钉屏、屏幕录制、划词翻译、翻译历史云同步、内置账号体系。

## 3. 技术选型

| 层 | 选型 | 理由 |
| --- | --- | --- |
| 应用框架 | Tauri 2.x + Rust | 团队熟悉、包体小、内存占用低，系统 API 调用能力强 |
| 前端 | React + TypeScript + Vite | 生态成熟，多窗口（选区/结果/设置）开发简单 |
| 全局快捷键 | tauri-plugin-global-shortcut | 官方维护，双端行为一致 |
| 屏幕捕获 | macOS 主用 ScreenCaptureKit，xcap 作为回退 | 原生抓帧更快（<50ms/屏），xcap 提供跨平台兜底 |
| 选区交互 | 全屏透明置顶窗口（前端自绘） | 跨平台一致的框选体验，避免各端原生实现差异 |
| OCR（macOS） | Vision 框架（VNRecognizeTextRequest） | 系统自带、免费、离线、中文准确率高 |
| OCR（Windows） | Windows.Media.Ocr | 系统自带、免费、离线，Win10 1809+ 可用 |
| 翻译 | 自定义 Provider trait，先实现 OpenAI 兼容接口 | 一套代码兼容 OpenAI、国产模型网关、Ollama |
| 配置存储 | 本地 JSON（Tauri app config dir） | MVP 足够；Key 存入系统钥匙串/凭据管理器 |

## 4. 架构设计

### 4.1 进程与窗口

- **Rust 核心进程**：快捷键监听、截图、OCR、翻译调用、配置与托盘
- **前端窗口**：
  - `overlay`：全屏透明无边框窗口，负责框选交互
  - `result`：结果浮窗，展示原文与译文
  - `settings`：标准设置窗口

### 4.2 核心数据流

```
全局快捷键
  → Rust 捕获屏幕位图
  → 打开 overlay 窗口，前端返回框选区域坐标
  → Rust 裁剪位图
  → OCR Provider（平台原生）→ 原文文本
  → Translate Provider（OpenAI 兼容）→ 译文
  → emit 事件给 result 窗口渲染
```

### 4.3 Rust 侧模块划分

- `capture/`：屏幕枚举、全屏捕获、区域裁剪、DPI 换算
- `ocr/`：`mod.rs` 定义 trait，`macos.rs` / `windows.rs` 分别实现
- `translate/`：Provider trait + OpenAI 兼容实现 + 错误重试
- `config.rs`：配置读写、校验
- `secret.rs`：Key 存取（macOS Keychain / Windows Credential Manager）
- `tray.rs`：托盘菜单与窗口调度

## 5. 目标目录结构

```
transnap/
├── src/                      # 前端
│   ├── windows/              # overlay / result / settings 三个窗口入口
│   ├── components/
│   ├── lib/
│   └── App.tsx
├── src-tauri/
│   ├── src/
│   │   ├── main.rs
│   │   ├── lib.rs
│   │   ├── capture/
│   │   ├── ocr/
│   │   ├── translate/
│   │   ├── config.rs
│   │   ├── secret.rs
│   │   └── tray.rs
│   ├── Cargo.toml
│   ├── tauri.conf.json
│   └── capabilities/         # Tauri 2 权限配置
├── docs/
│   └── PROJECT_PLAN.md
├── .github/workflows/        # CI：双端构建 + release
├── README.md
├── LICENSE
├── .gitignore
└── CONTRIBUTING.md
```

## 6. 里程碑与路线图

| 里程碑 | 内容 | 验收标准 |
| --- | --- | --- |
| M0 脚手架 | Tauri 工程、多窗口、全局快捷键、全屏截图 | 按快捷键能在 Mac 上完成一次全屏截图 |
| M1 选区 + OCR | overlay 框选、双端原生 OCR 接入 | 框选任意区域能得到正确文本，断网可用 |
| M2 AI 翻译 | OpenAI 兼容 Provider、结果浮窗、复制 | 配置 Key 后出译文，支持自定义 endpoint |
| M3 产品化 | 托盘、设置、Key 安全存储、开机自启、双端打包 | Mac/Windows 各产出可安装包，核心流程闭环 |
| M4 开源发布 | README/徽章、CI 自动构建 Release、Issue/PR 模板、贡献指南 | v0.1 正式发布，仓库可被外部贡献 |

后续候选：Linux 支持、本地翻译模型（Ollama 全离线）、翻译历史、贴图钉屏、划词翻译、截图标注。

## 7. 开源与合规

- 许可证：MIT
- 隐私边界写入 README：截图与 OCR 默认在本机完成；只有翻译环节会向用户自己配置的接口发送文本，不收集任何用户数据
- CI 使用 GitHub Actions，矩阵构建 macOS / Windows 安装包并附加 checksum
- 依赖引入前检查许可证兼容性，拒绝 GPL 传染性依赖
- 发布产物双端签名（Mac Developer ID + Windows 代码签名），未签名阶段在 README 明确说明

## 8. 主要风险与对策

| 风险 | 对策 |
| --- | --- |
| macOS 屏幕录制权限、辅助功能权限 | 首次启动引导授权，权限缺失时给出明确指引 |
| Windows 高 DPI / 多显示器坐标错乱 | 统一使用物理像素坐标，早期在多屏环境实测 |
| 全局快捷键与系统或其他软件冲突 | 提供自定义快捷键并做冲突检测提示 |
| OCR 对复杂排版识别差 | MVP 只保证文本提取可用；保留后续替换 OCR 引擎的接口 |
| API Key 泄露 | 不落地明文，存系统凭据库；前端不打印日志 |
| 各端 OCR 能力差异导致行为不一致 | trait 抽象 + 文档注明各端语言支持范围 |
