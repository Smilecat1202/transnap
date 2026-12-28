# Transnap

[![CI](https://github.com/Smilecat1202/transnap/actions/workflows/ci.yml/badge.svg)](https://github.com/Smilecat1202/transnap/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-3b6cf6.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/Smilecat1202/transnap?color=3b6cf6)](https://github.com/Smilecat1202/transnap/releases/latest)
[![Platform: macOS | Windows](https://img.shields.io/badge/platform-macOS%20%7C%20Windows-555.svg)](#安装)

[English](README.md) · **简体中文**

**Translate + Snap —— 按下快捷键，框选屏幕任意区域，即可对它执行 AI 操作：在并排面板里翻译文字、询问这张图的含义、标注、钉屏置顶，或丢到屏幕边缘的置物架。基于 Tauri 2 与 Rust 构建，以 MIT 协议开源。**

> 状态：v0.1.0 已发布，支持 macOS 与 Windows。
>
> 文档：[文档总索引](docs/README.md) · [开发总览](docs/development/README.md) · [发版流程](docs/development/release.md) · [更新日志](CHANGELOG.md) · [UI 设计稿](docs/design/README.md)

## 界面预览

<img src="assets/gifs/gif-translate.gif" width="720" alt="快捷键截屏、原生 OCR 与 AI 翻译一气呵成">

<img src="assets/screenshots/04-capture.png" width="720" alt="框选屏幕任意区域，带完整工具条">

<img src="assets/screenshots/05-translate-result.png" width="720" alt="AI 翻译，原文与译文对照呈现">

<img src="assets/screenshots/06-pin.png" width="720" alt="把截图钉在其他窗口最前面">

<img src="assets/screenshots/07-shelf.png" width="720" alt="屏幕边缘置物架，把截图和剪贴内容收纳成卡片">

<img src="assets/screenshots/03-toolbox.png" width="720" alt="内置七个离线工具的工具箱">

<img src="assets/screenshots/02-translation.png" width="720" alt="翻译设置：目标语言、译文风格与模型">

<img src="assets/screenshots/01-settings.png" width="720" alt="通用设置：外观、启动方式与拨叶笔记集成">

## 为什么选择 Transnap

- **流程即时**：全局快捷键 → 框选 → OCR → AI，全程不离开当前窗口
- **翻译快速**：原生 OCR 之后接 AI 翻译，原文与译文在结果面板中并排呈现
- **隐私优先**：截图与 OCR 都留在本机，只有提取出的文字会发送到你自己配置的 AI 端点
- **离线 OCR**：使用 macOS 原生 Vision 引擎，免费、无需在应用内下载模型
- **自带模型自由**：兼容 OpenAI 风格的 API，可对接 OpenAI、各类兼容网关，以及本地 Ollama
- **轻量**：小巧的 Tauri 安装包，而非臃肿的 Electron 应用

## 功能特性

- 可自定义全局快捷键，框选任意区域，实时显示尺寸，按 Esc 取消；按 E 在矩形与椭圆选区之间切换（椭圆外区域透明）
- 支持多显示器，每块屏幕一个独立遮罩；进入时整屏变暗并冻结
- 类似 Snipaste 的窗口自动检测：光标所在窗口会被自动选中，直到你拖出自由选区（Tab 切换）
- 光标处像素放大镜、取色器与测距标尺，支持键盘微调与八向调整手柄
- 中英文原生 OCR，带逐词边界框
- AI 翻译带处理指示与真实进度；结果在并排面板中呈现，可复制、可切换目标语言
- 屏幕钉图：让截图始终置顶，支持缩放、旋转、翻转、透明度、点击穿透与拖拽；钉图重启后保留，可保存为文件，也可一键全部显示或隐藏

  <img src="assets/gifs/gif-pin.gif" width="560" alt="钉屏置顶，并可随手拖动置顶窗口">
- 无需重新截图，直接把剪贴板里的文字或图片变成钉图
- 原地标注：矩形、椭圆、箭头、画笔、高亮、马赛克、序号与文字，支持撤销/重做与调色板
- AI 解释与追问：对整张截图做多模态讲解，流式输出，支持多轮对话
- 屏幕边缘置物架：截图与剪贴板内容以卡片堆叠，点击复制、双击移除、加星保留

  <img src="assets/gifs/gif-shelf.gif" width="560" alt="置物架滑出并上下滑动浏览卡片">
- 可选的拨叶笔记（Boyenote）集成：安装并配对拨叶笔记后，可直接从截图工具条把截图发送过去；未检测到兼容应用时入口隐藏
- 剪贴板历史（默认关闭）：记录文字与图片，内置密码类应用忽略名单
- 跨文字与图片 OCR 的历史搜索，可按类型筛选
- 纯文本粘贴（⌘⌥V / Ctrl+Alt+V）：一键去除富文本格式、粘贴干净文本，可开关并自定义快捷键
- 独立工具箱窗口，在概览页打开：所有全局快捷键、截图内按键与工具集中呈现，卡片可点击直达各工具
- 工具箱内置七个离线工具：
  - 二维码：从任意文字/链接生成，可复制或保存；解码二维码图片并打开链接
  - 图片批量处理：转换 PNG/JPG/WebP、调整 JPG 质量与缩放（百分比或最长边），原图不受影响
  - 文字提取：对任意图片运行原生 OCR 并复制可编辑文本，无需翻译
  - 开发者文本工具：JSON 格式化/压缩、Base64 与 URL 编解码（UTF-8 安全）、大小写/命名转换、简繁转换，全部在前端完成
  - 安全工具：基于 CSPRNG 的密码生成器，可控制长度与字符集并带熵值指示；以及流式文件哈希（MD5/SHA-1/SHA-256/SHA-512）用于校验下载
  - 防休眠：在演示与长任务期间保持系统或显示器唤醒，可定时自动释放
  - 批量重命名：查找替换（文本或正则）、大小写与序号规则，带冲突检查预览与两阶段提交，绝不覆盖文件
- 系统托盘，支持常驻模式与可选开机自启

## 平台支持

- macOS（Apple Silicon 与 Intel）—— 完整支持，提供通用 dmg，一个安装包通吃两种芯片
- Windows（64 位）—— 已支持，提供 NSIS 安装包，双击经 UAC 提权安装
- Linux —— 计划在后续版本支持

## 安装

前往 [GitHub Releases](https://github.com/Smilecat1202/transnap/releases/latest) 下载对应平台的安装包：

| 平台 | 文件 | 下载 |
|---|---|---|
| macOS（Apple Silicon + Intel 通用） | `Transnap_0.1.0_universal.dmg` | [下载](https://github.com/Smilecat1202/transnap/releases/download/v0.1.0/Transnap_0.1.0_universal.dmg) |
| Windows（64 位） | `Transnap_0.1.0_x64-setup.exe` | [下载](https://github.com/Smilecat1202/transnap/releases/download/v0.1.0/Transnap_0.1.0_x64-setup.exe) |

### 国内加速下载

如果 GitHub 下载慢或超时，可用下面任一加速通道，文件与 GitHub 完全一致，可用下方 SHA-256 校验。

**gh-proxy.com**

- [macOS DMG](https://gh-proxy.com/https://github.com/Smilecat1202/transnap/releases/download/v0.1.0/Transnap_0.1.0_universal.dmg)
- [Windows EXE](https://gh-proxy.com/https://github.com/Smilecat1202/transnap/releases/download/v0.1.0/Transnap_0.1.0_x64-setup.exe)

**ghproxy.net**

- [macOS DMG](https://ghproxy.net/https://github.com/Smilecat1202/transnap/releases/download/v0.1.0/Transnap_0.1.0_universal.dmg)
- [Windows EXE](https://ghproxy.net/https://github.com/Smilecat1202/transnap/releases/download/v0.1.0/Transnap_0.1.0_x64-setup.exe)

**蓝奏云**（文件夹，免登录下载，密码：`4ool`）

- [打开 transnap 文件夹](https://wwash.lanzouw.com/b01jtrqa1a)

**Windows**：双击安装包，在用户账户控制（UAC）弹窗点“是”，即可为所有用户安装。

**macOS**：打开 dmg 后将 Transnap 拖入“应用程序”文件夹。早期版本尚未签名与公证，首次启动若 Gatekeeper 拦截，右键点应用选**打开**并确认，或进入**系统设置 → 隐私与安全性**点**仍要打开**。截屏功能还需在同一隐私设置中授予屏幕录制权限。

### 校验下载完整性

v0.1.0 安装包的 SHA-256：

- `Transnap_0.1.0_universal.dmg`
  `1e62794842452120ba691e12e0bde7a3b37fcec551bbcb2110ce7f9520b78f92`
- `Transnap_0.1.0_x64-setup.exe`
  `e100fbd475b00c94416f0cbaa57432888051cb5adf2acf768c03e479ea5ad186`

也可以直接用 Transnap 工具箱里的「安全工具」对下载文件计算 SHA-256 进行比对。

## 权限说明

- **macOS**：截屏需要屏幕录制权限，首次提示时在系统设置 → 隐私与安全性中授予。
- API 密钥保存在本地加密保险库（AES-256-GCM，文件权限 0600），绝不会以明文写入设置。

## 开发

前置条件：稳定的 Rust 工具链、Node.js 与 pnpm。

```bash
pnpm install
pnpm tauri dev
```

其他常用命令：

```bash
pnpm build            # 类型检查并构建前端
cd src-tauri
cargo test            # 运行 Rust 测试
cargo fmt             # 格式化 Rust 代码
```

## 路线图

- [x] M0：脚手架、全局快捷键、全屏截屏
- [x] M1：区域遮罩 + macOS 原生 OCR
- [x] M2：兼容 OpenAI 的翻译，带并排结果面板
- [x] M3：设置、密钥安全存储、托盘、钉图、标注、置物架、剪贴板历史、AI 解释
- [x] macOS CI、release 工作流与 issue 模板
- [x] M4：首个公开 GitHub 版本 v0.1.0，macOS 与 Windows 双端发布
- [x] M5：经过验证的 Windows 支持
- [ ] 后续：macOS 签名与公证安装包

## 许可证

[MIT](LICENSE)
