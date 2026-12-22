# 拨叶笔记（Boyenote）集成

> Transnap 复用拨叶笔记桌面端内置的本地剪藏服务，把截图与翻译结果一键保存为拨叶笔记。配对一次即可，无需拨叶侧做任何改动。

## 1. 集成原理

- 拨叶笔记运行时会在本机启动一个 loopback HTTP 服务，只绑定 `127.0.0.1`，不对外暴露。
- 每个写请求都带 `Authorization: Bearer <token>`，令牌由用户从拨叶笔记「设置 → 剪藏配对」复制一次，与浏览器扩展的配对模型一致。
- 令牌不写明文：密封在 Transnap 现有加密保险库中，逻辑键为 `boyenote-clipper-token`，与 AI 服务商的 API Key 隔离存放（见 `secrets.rs`）。
- 整条链路：探测运行端口（必要时启动拨叶）→ 校验令牌 → 提交剪藏内容。

## 2. 端口探测与配对

| 项 | 值 / 说明 |
| --- | --- |
| 端口范围 | `27891`–`27900`，逐个探测 |
| 探活 | `GET /ping`，无需认证，成功即表示有服务在监听 |
| 令牌校验 | `GET /folders` 带 Bearer：返回 401 表示令牌被拒；其他状态（含 409「保险库未打开」）都证明令牌有效 |
| 多实例选择 | 正式版与开发版同时运行时，`find_authorized_port` 选择第一个接受令牌的端口，不盲信最低端口号 |
| 自动启动 | 无服务监听且已安装拨叶时，`ensure_authorized_port` 启动拨叶并轮询最多约 20 秒；已有服务但令牌被拒则返回「令牌不正确，请重新配对」，不重复启动实例 |

安装检测：macOS 检查 `/Applications/拨叶笔记.app` 与用户目录下的 Applications；Windows 走协议注册与安装目录，检测逻辑待真机确认。

## 3. 剪藏协议 `/clip`

提交方法为 `POST /clip`，请求体字段：

| 字段 | 内容 |
| --- | --- |
| `title` | 笔记标题，前端组装 |
| `siteName` | 固定 `Transnap` |
| `tags` | 固定追加来源标签 `Transnap`，再合并前端传入的标签，自动去重 |
| `markdown` | 笔记正文，原文与译文由前端组装 |
| `targetFolder` | 保存位置，取自设置项 `boyenote_target_folder`，根目录时为空 |
| `images` | 图片数组：`filename`、`contentType`（按扩展名推断）、`dataBase64` |

图片来源优先级：内存中的截图 PNG 字节（`png` 参数）优先，否则读取已保存的 `imagePath`；纯文本结果不传图片。

**图片占位符**：后端为每张图生成 `clip-img:0000` 形式的令牌，并包成 Markdown 图片语法 `![](clip-img:0000)`。拨叶保存图片后会把令牌替换为库内相对路径，因此笔记内联渲染图片；若只放裸令牌，会退化成纯文本路径。已存在的令牌不重复追加。

## 4. 反馈表单

应用内反馈走独立的云端入口，不依赖本地拨叶服务：

- 地址：`POST https://license.boyenote.com/feedback`，公开端点、按设备限流，无需管理员凭证。
- 字段：`category`（`bug` / `suggest` / `other`，非法值归一为 `other`）、`source` 固定 `transnap`、`content`、`contact`、`deviceId`、`platform`、`appVersion`。
- 设备 ID 为 128 位随机数（32 位十六进制），首次生成后持久化在配置目录 `device-id` 文件，保证跨重启稳定，用于服务端限流。
- 平台与应用版本自动采集，用户只需填写反馈内容；空内容在发请求前直接拦截。

## 5. 后端命令

| 命令 | 作用 |
| --- | --- |
| `boyenote_status` | 返回 `installed`、`running`、`port`、`paired` 状态快照 |
| `boyenote_save_token` | 保存配对令牌；传空值清除配对 |
| `boyenote_folders` | 列出当前打开保险库的文件夹，供前端建树选择 |
| `save_to_boyenote` | 提交一条剪藏（标题、正文、标签、图片） |
| `submit_feedback` | 提交一条应用内反馈 |

## 6. 关键文件

后端：

- `src-tauri/src/boyenote.rs`：端口探测、配对、`/clip` 提交与命令实现
- `src-tauri/src/feedback.rs`：反馈表单提交
- `src-tauri/src/secrets.rs`：令牌与 API Key 的加密保险库
- `src-tauri/src/config.rs`：`boyenote_target_folder` 等设置持久化

前端：

- `src/components/BoyenoteIntegration.tsx`：通用页的集成卡片，配对状态、令牌输入与文件夹树
- `src/components/BoyenoteButton.tsx`：各页面的保存按钮，按安装/配对状态切换文案
- `src/components/boyenote.ts`：IPC 封装与类型定义
- `src/components/FeedbackModal.tsx`：反馈表单弹窗

挂载位置：集成卡片在「设置 → 通用」；反馈入口在「设置 → 关于」；保存按钮分布在截图遮罩、选区窗口、置物架、OCR 文字提取面板与翻译面板。未配对或未安装时，保存入口按条件隐藏或转为配对引导，不展示无效动作。

## 7. 状态与待办

- macOS 已完成配对、剪藏、文件夹选择、翻译结果保存与反馈提交的真机验证。
- Windows 端的安装检测、应用启动路径与本地服务端口探测待真机回归。
