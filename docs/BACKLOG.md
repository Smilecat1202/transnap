# Transnap 需求池（Backlog）

> 这是一份**持续维护的需求台账**，用来追踪每个功能的状态与优先级。PRD 回答"为什么做、产品是什么"，本文件回答"现在有什么、接下来做什么"。
> 新增需求先进入本文件，排期后再开发，不临时加塞。

## 图例

- 状态：✅ 已完成 ｜ 🔧 部分完成（待补） ｜ ⬜ 未开始
- 优先级：**P0** 第一梯队（近期重点） ｜ P1 已交付核心 ｜ P2 待议 ｜ P3 远期想法

---

## 一、总台账

### 截图与标注

| 编号 | 需求 | 状态 | 优先级 | 备注 |
| --- | --- | --- | --- | --- |
| F1 | 全局快捷键唤起截图，可自定义 | ✅ | P1 | 默认 ⌘⇧X，进入即冻结 |
| F2 | 区域框选：遮罩、实时尺寸、多屏、高 DPI、Esc | ✅ | P1 | 双屏独立覆盖窗口 |
| F13 | 标注工具盘 | ✅ | P1 | 已扩至 8 种，见下 |
| — | 窗口自动检测选中（Snipaste 式） | ✅ | P1 | Tab 切换，拖动转自由框选 |
| — | 选区二次调整：移动 + 八向手柄 | ✅ | P1 | 键盘方向键微调 |
| — | 像素放大镜 | ✅ | P1 | 十字边缘自动展示 |
| — | 取色器 | ✅ | P1 | 放大镜信息条，C 复制 |
| — | 测距工具 | ✅ | P1 | 线段长度 + dx/dy |
| F23 | 截图文字识别独立入口 | ✅ | **P0** | 不依赖翻译，直接出可复制文本 |
| — | 工具条右下角定位与按钮重排 | ✅ | P1 | 右对齐选区右边缘，复制最右、关闭移到操作区最左防误点 |
| — | 窗口拾取过滤增强 | ✅ | P1 | 排除屏幕外窗口与 Helper 全屏占位窗口 |
| — | 工具条宽度测量修复 | ✅ | P1 | 回调 ref 测真实宽度，修复右边缘超出选区 |
| — | 多屏焦点自动切换 | ✅ | P1 | 本地事件监听按指针位置把对应 overlay 置为关键窗口，修复跨屏无响应 |
| — | 选区边框可见性增强 | ✅ | P1 | 描边加粗 + 白晕柔光，缩放控制点同步增强 |
| — | 文字标注输入修复 | ✅ | P1 | 窗口置关键 + 多时机聚焦，点画布即可随时输入、回车固化 |
| — | 已放置文字拖动 | ✅ | P1 | 抓取后按偏移跟随，抓手/抓取光标，落点即新位置 |
| — | 文字输入框透明化与原地编辑 | ✅ | P1 | 去白底/聚焦蓝框，只剩字与光标；原地点击续编辑、超阈值才拖动 |
| — | 应用图标重设计（深蓝、透明无白边） | ✅ | P1 | 深蓝渐变+连续取景框+闪电，圆角外透明，覆盖窗口/Dock，留 1024 母版 |
| — | 托盘单色模板图标 | ✅ | P1 | 单色 alpha 模板，系统按菜单栏深浅自动反色，符合 macOS 规范 |
| — | 托盘驻留与登录静默自启 | ✅ | P1 | 关窗驻留不退出；自启只显托盘；无窗口点 Dock 重开 |
| — | 截图不隐藏任何窗口 | ✅ | P1 | overlay 出现前抓帧且不排除自身窗口，所有窗口原样冻结 |
| — | 复制提速并去掉成功对勾 | ✅ | P1 | 去 450ms 固定停留，字节走原始通道，写入即关闭，支持双击复制 |
| — | 截图模块原生重构（冻结/跟随/光标） | ✅ | **P0** | 静态帧下沉为不透明 NSImageView 底层、WKWebView 透明；窗口检测改 SCK windowLayer 命中并修正坐标系；原生十字光标；真机验证全屏冻结、置物架进帧、框选挖空、复制闭环。**双屏回归（2026-12）**：两块 4K 非镜像屏均正确 dim 冻结、各自帧内容准确，Esc 同时关闭两块屏并恢复实时；跨屏边界框选留待真机验收 |
| — | 修复自定义快捷键偶发被重置回默认 | ✅ | P1 | 静态审查无主动覆盖路径，锁定根因为 `config::save` 用非原子 `fs::write`：写入中途崩溃/磁盘满会截断 settings.json，下次启动解析失败即整体静默回退默认。改为**原子写入**（同目录临时文件写完再 rename 覆盖，失败清理临时文件），并给 `load` 解析失败加明确日志、不再静默回退。真机验证改 ⌘⇧Z 持久化、无临时文件残留、重启保留且可触发，再恢复默认 ⌘⇧X；fmt/clippy 干净、**49 测试通过** |
| — | 修复冻结帧是按键前几秒旧画面、并去掉黑色入场动画 | ✅ | **P0** | 两个问题同源：旧时序先 `show` 覆盖窗（显示空 NSImageView + loading 灰层）再在 worker 抓帧，且 `SCShareableContent` 用 `OnceLock` 长期缓存导致内容陈旧；空帧与帧切换产生黑色入场。**根因修复**：① 删除 content 长期缓存，每次抓帧实时 `SCShareableContent::get()`、不排除任何窗口；② 调换时序——worker 先抓帧、帧就位后再在主线程无动画 `orderFront`（`setAnimationBehavior(None)`），窗口出现即带完整帧，无 loading 中间态、无黑色入场。**真机量化验证**：动态秒表冻结读数=按键瞬间读数（实时、非旧帧），且多张截图读数一致（静止）；窗口自动跟随蓝框内部全亮、手动框选挖空正常。**唤起提速**：发现 native 帧路径（macOS SCK）网页 canvas 透明、从不消费 PNG，4K PNG 编码（单屏约 2 秒）纯属阻塞，改为仅对 `native_frame=false` 的 xcap 兜底路径编码；按键到覆盖窗出现由 **4852ms 降至 294ms**。fmt/clippy/tsc 干净、**49 测试通过** |
| — | 修复冻结错画面（残留旧帧）并让窗口识别只命中鼠标当前最前方窗口 | ✅ | **P0** | 真机在视频页截屏却冻结到旧的秒表页，且窗口跟随会选到后面的窗口。两个根因：① 覆盖窗复用，`dismiss` 只清了帧数据、没清 NSImageView 图像，旧帧残留在隐藏窗口里；② 窗口列表按 `window_layer` 重新排序，同层窗口的真实前后关系丢失。**修复**：① 新增 `clear_native_frame_layer`，dismiss 时在主线程把帧层 `setImage(None)` 再隐藏，复用窗口不残留任何像素；② macOS 窗口枚举改用 xcap（底层 `CGWindowListCopyWindowInfo`，严格按真实 front-to-back z-order 返回），不再按 layer 重排，前端 `detectWindow` 取第一个包含鼠标点的窗口，即鼠标当前位置最前方的应用窗口。**真机验证**：视频页冻结的是当前实时视频帧（非秒表）；后端真实窗口顺序与坐标翻转核对正确。fmt/clippy 干净、**49 测试通过** |

### 剪贴板与文本

| 编号 | 需求 | 状态 | 优先级 | 备注 |
| --- | --- | --- | --- | --- |
| F17 | 剪贴板监听，敏感应用忽略、去重 | ✅ | P1 | 开关持久化，重启自动恢复监听 |
| F18 | 历史搜索，按来源/类型筛选 | ✅ | P1 | 图片 OCR 文本可检索 |
| F19 | 纯文本粘贴 | ✅ | **P0** | 默认 ⌘⌥V，一次按键净化并粘贴，可开关/自定义 |
| F20 | 固定收藏，置顶不过期 | ✅ | P1 | ★ 标记 |
| F10 | 统一条目库，本地存储 | ✅ | P1 | 入库时机已后移到复制/保存 |
| — | 监听开关持久化 | ✅ | P1 | 加 clipboardWatchEnabled 字段，setup 按配置自启 |
| — | 图片后台异步 OCR 回写 | ✅ | P1 | 不阻塞复制/保存，完成后图片可全文搜索，并发稳定 |

### 贴图与置物架

| 编号 | 需求 | 状态 | 优先级 | 备注 |
| --- | --- | --- | --- | --- |
| F12 | 贴图钉屏 | ✅ | P1 | 缩放、半透明、鼠标穿透 |
| F11 | 屏幕置物架 | ✅ | P1 | 边缘卡片，单击复制、双击移除 |
| — | 修复置物架点 × 无法隐藏 | ✅ | P1 | wry 的 set_visible 只对 WKWebView setHidden、不 orderOut NSWindow；新增 set_window_visible_native 在 macOS 直接 orderOut/orderFront 原生窗口，非 macOS 回退普通 show/hide |

### 图像与系统

| 编号 | 需求 | 状态 | 优先级 | 备注 |
| --- | --- | --- | --- | --- |
| F21 | 图片批处理：压缩/格式转换/批量改尺寸 | ✅ | **P0** | 本地 image crate，离线完成 |
| F22 | 二维码生成与识别 | ✅ | **P0** | 与截图联动，截码直接识别 |
| F6 | 系统托盘 + 开机自启 | ✅ | P1 | 常驻后台 |
| F24 | 文本工具箱：JSON、Base64/URL、大小写、简繁 | ✅ | P2 | 纯前端离线，见 tools/text.md |
| F25 | 安全工具：密码生成 + 文件哈希校验 | ✅ | P2 | 全程本地离线，见 tools/security.md |
| F26 | 防休眠（咖啡因）：阻止系统/显示器睡眠，可定时 | ✅ | P2 | 本地系统 API，见 tools/sleep.md |
| F28 | 批量重命名：查找替换/正则/序号/大小写，可预览 | ✅ | P3 | 本地两阶段提交，见 tools/rename.md |
| F30 | 工具概览页：集中展示快捷键与快捷操作，可跳转 | ✅ | P2 | 工具窗默认首页，见 tools/overview.md |
| F7 | 设置页（截图/剪贴板/AI/关于四类） | ✅ | P1 | AI 区占位 |
| F8 | 凭据安全（Keychain/Credential Manager） | ✅ | P1 | 不写明文 |
| F9 | 权限引导 | ✅ | P1 | 屏幕录制授权 |
| F3 | 原生 OCR（Vision / Windows.Media） | 🔧 | P1 | macOS 已做，Windows 待真机 |
| F4 | OpenAI 兼容翻译 | ✅ | 后置 | 能力保留，当前不打扰 |
| F5 | 结果浮窗 | ✅ | 后置 | 对照、复制、重译 |
| F14 | AI 解释与多轮追问 | ✅ | 后置 | 流式输出 |
| F16 | 处理中状态与进度 | ✅ | P1 | 可 Esc 中断 |

---

## 二、第一梯队（P0）需求详情

### F19 纯文本粘贴（✅ 已完成）

- **用户价值**：从网页、文档、PDF 复制的内容带字体、颜色、表格样式，粘贴到 IM、邮件、笔记里经常乱版，需要一键得到干净文本。
- **交付内容**：
  1. 全局快捷键默认 ⌘⌥V / Ctrl+Alt+V（历史搜索已占用 ⌘⇧V，故用 Alt 避免冲突），可在设置页自定义。
  2. 触发后：净化剪贴板（剥离 RTF/HTML 富格式）→ 立即向当前应用合成粘贴动作，一次按键即得到纯文本。
  3. 设置页提供开关与快捷键录制；剪贴板为图片等非文本内容时静默不动作。
- **技术要点**：arboard 读写净化；macOS 用 CoreGraphics `CGEvent` 合成 ⌘V，Windows 用 `SendInput` 合成 Ctrl+V，统一接入全局快捷键管理器。

### F21 图片批处理

- **用户价值**：邮件/表单上传限制大小、需要统一格式或尺寸时，不必再装一个图片工具；选中一批图片本地一次性处理。
- **范围**：
  - 单张/批量压缩（质量可调、目标体积可选）。
  - 格式互转：PNG / JPG / WebP。
  - 批量改尺寸（按像素、百分比、最长边）。
- **技术要点**：复用现有 `image` crate，纯本地、离线；输出到 `Pictures/Transnap/batch/transnap-{时间戳}/`，文件名加 `-transnap` 后缀，原图永不改动。JPG 质量可调，WebP 走无损编码。

### F22 二维码生成与识别

- **用户价值**：把一段文字/链接快速变成二维码；截图或图片里的码直接解码，不用掏手机。
- **范围**：
  - 生成：输入文本/链接，可选尺寸与容错率，支持复制、保存。
  - 识别：支持截图选区和图片文件，解码后可复制文本或打开链接。
- **技术要点**：`qrcode` 生成矩阵、自行用 `image` 渲染 PNG，`quircs` 离线解码；识别入口与截图工具条联动，链接可直接打开。

### F23 截图文字识别独立入口

- **用户价值**：很多时候只想要图里的文字，不需要翻译。把已有的 OCR 能力独立成"提取文字"，结果直接可复制。
- **范围**：截图/选图后调用原生 OCR，输出纯文本，支持复制、重新框选。
- **技术要点**：复用 F3 的 Vision / Windows.Media 能力，不经过翻译链路。

---

## 三、待议池（P2/P3，暂不承诺）

| 编号 | 需求 | 优先级 | 说明 |
| --- | --- | --- | --- |
| ~~F24~~ | 文本工具箱：JSON 格式化、Base64/URL 编码、繁简、大小写 | ✅ 已完成 | 已提前交付，见总台账 |
| ~~F25~~ | 密码生成 + 文件哈希校验 | ✅ 已完成 | 已提前交付，见总台账 |
| ~~F26~~ | 防休眠（咖啡因） | ✅ 已完成 | 已提前交付，见总台账 |
| F28 | ~~批量重命名~~ | ✅ | 已完成，见 tools/rename.md |

---

## 三·补、Snipaste 对标差距（2026-12 走查，待排期）

> 以本机 Snipaste 2.9 为标杆逐项走场景后的差距。已对齐项不再列出；下表为待补项，按建议优先级排序。

| 编号 | 差距 | 建议优先级 | 说明 / 场景 |
| --- | --- | --- | --- |
| G1 | ~~唤起慢一拍：先抓帧后显示遮罩~~ **已完成（2026-12）** | **P0** | 已改为先即时显示遮罩、ScreenCaptureKit 后台并行抓帧并排除 overlay 窗口；真机验证 150ms 内出遮罩、帧不含遮罩 |
| G2 | ~~全屏选区快捷键（W）~~ **已完成（2026-12）** | **P1** | 一键选整屏；同时修复隐藏 overlay 离屏停放（show 前按 monitor 重新定位）与全屏时工具条负坐标（改为贴选区内部底部 inside）；真机验证选区 1920×1080、工具条完整可见 |
| G3 | ~~贴图旋转 90°（1/2 键）~~ **已完成（2026-12）** | **P1** | 1 逆时针 / 2 顺时针，窗口宽高随 90°/270° 互换、180° 保持；新增 P 键键盘贴图。真机验证 0/90/180/270 各角度与旋转+缩放组合。顺带修复两处真实缺陷：① W 建全屏选区只改 rect 未编码 PNG，导致贴图/复制无图；② 副屏 overlay 把 xcap 逻辑点误当物理像素（PhysicalPosition），窗口偏移半屏，改用 LogicalPosition |
| G4 | ~~剪贴板文本/图片直接转贴图（F3）~~ **已完成（2026-12）** | **P1** | 无需先截图，复制后直接贴。历史窗口每条目加「贴图」按钮：文本经离屏 Canvas 渲染为透明背景 PNG（仅字形、按显式换行分段+逐字符自动换行、HiDPI 缩放），图片经 pin_capture 贴图，均居中显示；后端新增 read_clipboard_for_pin 命令（先文本后图片，物理尺寸按 scale 换算逻辑尺寸）。真机验证文本贴图透明背景、文字清晰，图片贴图完整 |
| G5 | ~~一键隐藏/显示所有贴图（Shift+F3）~~ **已完成（2026-12）** | **P1** | 多贴图时临时让开屏幕。PinStore 新增全局可见性状态（默认可见），新增 toggle_pins 命令：遍历所有 pin- 窗口统一 show/hide；新建贴图跟随当前可见性，状态与窗口始终一致。真机验证两个贴图窗口一键隐藏（从屏幕窗口列表消失）与恢复 |
| G6 | ~~贴图持久化/自动恢复~~ **已完成（2026-12）** | **P1** | 贴图落盘、重启自动恢复。数据集中在 `pins/`：每贴图一个 `<id>.png` 加 `pins.json` 记录位置/基础尺寸/缩放/旋转/不透明度/鼠标穿透（camelCase，缩放与不透明度缺省为 1，兼容旧记录）。新建贴图即写盘，缩放/旋转/透明度/穿透变化即时保存，拖动防抖 400ms 保存位置，关闭即删 PNG 并清空记录；启动时 restore_pins 重建窗口并把 id 计数器推到已恢复编号之后，前端挂载读取状态还原外观。真机验证落盘、状态实时更新、重启完整恢复（120%/旋转90°/半透明均还原）、关闭即删除 |
| G7 | ~~托盘加贴图入口~~ **已完成（2026-12）** | **P1** | 托盘菜单新增「显示/隐藏所有贴图」项，复用 G5 的 toggle_pins 统一显隐。因 Tauri 2.13 的 TrayIcon 仅提供 set_menu、无菜单 getter，无法在回调中动态改单项文字，故采用两义皆通的中性标签，无需随状态切换。真机验证菜单入口存在，点击后贴图隐藏、再次点击恢复 |
| G8 | ~~椭圆选区（E）~~ **已完成（2026-12）** | P2 | 区域形状切换。新增选区形状状态（矩形/椭圆，共用同一外接几何），E 键在 selecting/selected 阶段切换并即时重编码。椭圆模式遮罩改用全屏 SVG 经 evenodd 挖椭圆洞（矩形仍为四块 dim），选区边框 border-radius 50% 成椭圆，八向调整手柄保留；输出 PNG 在绘制前先 clip 椭圆路径，椭圆外完全透明。真机验证切换可逆、遮罩挖洞与椭圆边框正确、复制图四角透明且透明像素占比 21.3%（与理论值 1-π/4≈21.5% 吻合）、椭圆贴图窗口外透明。自由手绘选区（C）暂不做，使用频率低 |
| G9 | ~~贴图水平/垂直翻转（3/4 键）~~ **已完成（2026-12）** | **P2** | 贴图支持水平/垂直镜像。PersistedPin 加 flipH/flipV（缺省 false，兼容旧记录），前端 transform 追加 scaleX/scaleY，工具条在旋转按钮后加两个翻转按钮并以激活态标识；翻转只改镜像、不改变窗口尺寸。真机验证水平翻转、垂直翻转、双轴组合，以及重启后翻转状态完整恢复 |
| G10 | ~~贴图缩略图模式（Shift+双击）~~ **已完成（2026-12）** | **P2** | 多贴图节省空间。PersistedPin 加 thumbnail/preThumbZoom（缺省 false/1，兼容旧记录）：进入缩略时记住当前 zoom 并把窗口缩到固定 THUMB_ZOOM=0.2，再次恢复到原 zoom。双击按 Shift 区分——Shift+双击切换缩略、普通双击仍关闭；工具条在「穿透」后加「缩略」按钮并以激活态标识。applyZoom 内部统一改尺寸并持久化，无需额外保存。真机验证缩略到 20%、再点恢复 100%、重启后缩略状态保留且可恢复 |
| G11 | ~~贴图上继续标注/取色（空格/Alt）~~ **已完成（2026-12）** | **P2** | 钉屏后再加工。标注坐标统一在基础物理像素坐标系（naturalWidth×naturalHeight），标注 canvas 与图片共享同一 CSS position/transform，形状自动跟随旋转/翻转/缩放；标注以 `serde_json::Value` 原样持久化（后端不重复定义 Shape schema）。提供画笔/箭头/矩形/文字/橡皮五个工具加撤销，线宽 4、字号 28（物理像素），文字输入框全透明、仅光标与字形，回车固化、Esc 取消。取色支持 Alt 临时取色与工具条「取色」按钮：离屏基础帧缓存 ImageData，气泡显示 HEX/RGB，点击即设为当前标注颜色并复制 HEX。真机验证各工具、撤销、标注跟随旋转、保存图含标注、重启后标注恢复。**修复一个真实缺陷**：`sampleRgba` 误用专为 0–255 通道设计的 `clampByte` 限制坐标，任何 x>255 的横坐标都被夹到 255（取色恒返回左侧白色），改为按帧宽高 clamp；修复后取色结果与独立像素分析逐点吻合（#6265E4、#A6957E） |
| G12 | ~~颜色值转贴图~~ **已完成（2026-12）** | **P2** | 取色后把色块贴在屏上做比对，避免复制 hex 被下一次复制覆盖。新增 `colorSwatch.ts`：离屏 Canvas 画 150×104 圆角色卡，按相对亮度（Rec.709，阈值 0.55）自动选深色/白色文字，1px 描边保证同色背景下边缘可见，HiDPI 渲染、透明背景。取色放大镜气泡加「贴图」按钮（拦截冒泡，不触发底层复制），复用通用 pin_capture 把色卡贴在热点旁，无需改后端。真机验证深色 #0F0F0F 白字、纯白 #FFFFFF 深色字均清晰，圆角描边正常；node 复核白/浅灰/黄/中灰/蓝/黑及阈值边界的文字色选择 |
| G13 | ~~自定义颜色~~ **已完成（2026-12）** | **P2** | 调色板自由取色。自定义入口本就接有原生 `input[type=color]`，真机走查发现其外观被 label 的 `border:2px dashed` 在 20px 小圆上渲染成 8 个块状虚线（看似齿轮/花边形）。改为透明 solid 边框占位（防 active 时布局跳动）+ 圆形色块 swatch + 居中加号，原生 input 透明铺满仍可点击；选中非预设颜色时入口加 active 边框，12 个预设圆点不高亮。真机验证齿轮消失、可打开系统取色器、选 #942192 后入口显示该色并高亮、画笔画线确为该自定义颜色 |
| G14 | ~~贴图保存到文件~~ **已完成（2026-12）** | **P2** | 钉屏图另存。贴图工具条在「穿透」后、「关闭」前加「保存」按钮，复用 save_image_to_pictures 写入 `图片/Transnap`，目录自动创建、重名自动加 -1/-2 序号；按钮短暂显示「已存」反馈（1.6s 后恢复）。**已升级为所见即所得**：不再存原始 PNG，改为离屏 Canvas 按当前缩放/旋转/翻转/不透明度渲染后再导出，输出尺寸随 90°/270° 互换、不透明度烘焙进 alpha。真机验证旋转 90°+水平翻转+120%+不透明度 0.85 后，保存图与屏幕一致（840×844、最大 alpha 217≈255×0.85） |
| G15 | ~~历史选区回放（, / . 键）~~ **已完成（2026-12）** | **P2** | 手滑找回选区。单会话维护选区历史栈与当前指针：新拖拽、窗口检测、W 全屏确定的选区依次入栈，逗号后退、句号前进并即时重编码，到最旧/最新后按键不再移动；回看历史时再确定新选区会截断其后的"未来"分支。每会话（loadFrame/dismiss）清空。真机验证多区入栈、逗号句号往返、边界停留，以及从旧选区分叉后旧分支被正确丢弃 |
| G16 | ~~独立折线工具（多段直线）~~ **已完成（2026-12）** | **P2** | 连续线段/折线标注，画笔只能画自由曲线、无法保证笔直。`annotate.ts` 新增 `LineStripShape`（type:"lineStrip"，points 为有序顶点、相邻点连直线，round cap/join），加入 Shape 联合并在 renderShapes 增加渲染分支，hitTestShape 把画笔与折线合并按逐段距离判定。PinWindow 新增折线草稿状态：单击追加拐点、移动时实时画到光标的预览段，双击或 Enter 结束（顶点≥2 才落 shape），Esc 取消草稿（不退出标注），切走工具丢弃未完成草稿；工具条加「折线」按钮。真机验证拐点与预览段、Enter/双击结束、撤销、折线持久化（lineStrip 3 顶点）、重启恢复、旋转 90° 后折线跟随；全量 54 测试通过、零弹窗 |
| G19 | ~~快捷键自定义与冲突反馈~~ **已完成（2026-12）** | P1 | 修复「无法自定义快捷键」：录制时主键误取修饰键自身的物理码（ShiftLeft 等）导致后端解析失败，现忽略修饰键事件、等待真正主键。冲突反馈：经核实 Carbon `RegisterEventHotKey` 仅在前台应用不处理时才回退触发、注册期无法 API 检测冲突，故改为——注册失败明确 toast 报错并提示更换，成功给「已更新」反馈，设置页加静态说明「无反应多为冲突，更换组合键即可」；移除会误报的短超时与不可靠的 keyup 探测。真机验证可改 ⌘⇧A 并持久化、成功/失败提示均到位，54 测试通过、零弹窗 |
| G20 | ~~置物架渲染修复（点开只显示灰色骨架线）~~ **已完成（2026-12）** | P1 | 数据层正常（items.json 368 条、AX 树枚举全部卡片），但视觉上每个卡片坍缩成一条灰色横线、文字与缩略图不可见。根因：`.shelf-list` 为 flex column 容器，369 个 `.shelf-card` 默认 `flex-shrink:1` 被平分压缩，内容又被 `overflow:hidden` 裁掉、列表无法滚动。给 `.shelf-card` 加 `flex-shrink:0` 后卡片保持自然高度、超出由列表滚动。真机验证缩略图/文本/时间/来源/☆全部正常渲染、可滚动，收藏☆↔★切换正常，54 测试通过、fmt/clippy 干净、零弹窗 |
| G21 | ~~置物架与历史记录分工~~ **已完成（2026-12）** | P1 | 两者此前都拉全量 `list_items`、内容重复。明确分工：**置物架=常驻快速取用**，新增后端 `list_shelf_items`（全部 pinned + 最近 30 条非 pinned，常量 `SHELF_RECENT_LIMIT`），边缘栏保持轻量、不再一次渲染几百张图；**历史记录=全量查找**，沿用 `search_items` 全文搜索 + 类型过滤。选取逻辑提取纯函数 `select_shelf_items` 并加两个单测（pinned 全保留且置顶、不足 30 全保留）。真机验证置物架精确显示 30 张卡片、收藏☆↔★正常，56 测试通过、fmt/clippy 干净 |
| G22 | ~~置物架视觉重设计（Liquid Glass 精致化）~~ **已完成（2026-12）** | P2 | 旧版写死深色、半透明卡片千篇一律、图片与元信息割裂、不跟随主题。重写为：复用全局 Liquid Glass token（玻璃 blur+saturate、圆角、阴影），**自动跟随深浅色**；新增顶部分段过滤（全部/图片/文本）；图片卡片缩略图+右上角毛玻璃浮动收藏钮，文本卡片带类型徽章，**颜色值（#hex）自动渲染真实色块+等宽字体**；pinned 项 accent 描边高亮；复制反馈改为顶部非阻断毛玻璃 pill「✓ 已复制」（不再盖整张卡片）；定制细滚动条、精致空态、卡片轻入场与 hover 上浮、键盘焦点环。真机验证三类过滤/图片/颜色色块/复制/收藏全部正常，56 测试通过、fmt/clippy 干净 |
| G23 | ~~置物架改实色纯净不透明面板（替换玻璃方案）~~ **已完成（2026-12）** | P1 | 用户反馈半透明毛玻璃与桌面背景混在一起、看不清，且 backdrop-filter 随背后壁纸/滚动变化导致颜色「自己变」。改为**完全不透明实色面板**：浅色 `#FFFFFF` 底、深色实色 `#1C1E24` 底，彻底移除 backdrop-filter；内部表面用同色系实色分层（卡片 `#F4F5F7`/`#262932`、hover 更深一档），靠发丝描边、柔和外投影、留白与排版做精致，颜色恒定不随背景变化。图片上的浮动收藏钮与复制 pill 为小元素保留半透明深色（保证在任意图片上可读）。真机验证深浅色均清晰稳定、与背景彻底分离，类型过滤/颜色色块/复制/收藏正常，56 测试通过、fmt/clippy 干净，主题已恢复 system |
| G24 | ~~修复主界面深色模式文字看不清~~ **已完成（2026-12）** | P1 | 真机复现：深色下原生材质 `NSVisualEffectMaterial::FullScreenUI` 过于透明，透出桌面壁纸导致背景发灰发绿、颜色随壁纸变化，叠加 `--tn-muted #9aa3b2` 描述文字对比度仅 3.88（低于 WCAG AA 4.5）。两处修复：① 材质换为标准窗口背景 `WindowBackground`，深浅色均为稳定实色、不再透出壁纸；② 深色 `--tn-muted` 由 `#9aa3b2` 调亮为 `#b8bfca`，卡片上对比度提升到 5.33，且与近白标题 `#e8ebf2` 保持层级。真机验证深色描述/导航文字清晰、浅色无回归，tsc/fmt/clippy 干净、56 测试通过零弹窗，主题已恢复 system |
| G25 | ~~隐藏式边缘置物架（自动隐藏，鼠标靠右缘滑出）~~ **已完成（2026-12）** | P1 | 按用户方案（类比 macOS Dock 自动隐藏）：窗口背景全透明贴右缘、平时仅一个低对比竖条把手（edge 窗口，8pt 宽、0.6 屏高、垂直居中），鼠标移到屏幕右边置物架从右向左滑出，卡片完全不透明、顶部突出来源与相对时间（title 挂完整时间），固定 120pt 预览区按类型显示图片缩略图（cover）/文本 5 行截断/颜色值色块+等宽值，右上角浮动收藏钮。**双窗口协作**规避透明区鼠标穿透死循环：edge 触发窗始终不穿透，shelf 面板窗创建即穿透、CSS translate 隐藏，打开时取消穿透并 orderOut edge、关闭时 orderFront edge 并在 280ms 滑出动画后重新穿透。**根因**：macOS 非激活透明置顶窗口的 NSTrackingArea mouseExited 不可靠（前端 onMouseLeave 恒不触发），改为 Rust 全局光标轮询（独立线程 90ms，`NSEvent::mouseLocation` 读真实光标，离开面板持续 340ms 才自动收起），前端只做动画。真机用 CGEvent 投递真实鼠标移动验证：进 edge 滑出、面板内保持、移出约 340ms 自动收起、edge 恢复，深浅色均清晰；tsc/fmt/clippy 干净、56 测试通过零弹窗 |
| G26 | ~~修复截屏灰屏、选区不挖空（P0 阻断）~~ **已完成（2026-12）** | P0 | 真机复现：按快捷键后只剩半透明灰遮罩、冻结帧不可见（透出实时桌面），拖拽选区也不挖空。经可见诊断与对照实验锁定根因——**透明 WKWebView 上对 3840×2160 真实帧做单次全屏 `putImageData` 会拆除 canvas 的合成层，导致整个 canvas 不显示**（数据/布局/层级均正常，小区域 putImageData、分块 putImageData、fillRect、drawImage 离屏纯色均正常；分块 putImageData 有 512 网格拼接缝）。修复：抓帧成功后在 **Rust worker 线程用 `image` 的 PngEncoder 把每帧编码为 PNG**（`RawScreen.png`，新增 `/framepng/{idx}` scheme 返回 `image/png`，原 `/frame/{idx}` raw RGBA 保留供取色/放大镜/裁剪），前端改为 `fetch PNG → createImageBitmap → drawImage`，绕开全屏 putImageData 且无拼接缝；webview 端 fetch+draw 实测约 78ms（原前端 toBlob 方案 171ms，其中 PNG 编码 113ms，现编码已在 worker 线程提前完成）。同时恢复窗口层级为 NSScreenSaverWindowLevel、移除全部诊断代码与样式。真机验证：冻结帧/dim 正常、选区框内明亮（亮度 238）框外压暗（161）、Enter 复制后 0.6s 内窗口消失且剪贴板含 PNG/TIFF 多格式、无弹窗；tsc/fmt/clippy 干净、**57 测试通过** |
| G27 | ~~设置窗口标题与红绿灯对齐、间距优化~~ **已完成（2026-12）** | P2 | 真机像素测量：标题文字垂直中心与红绿灯中心仅差 0.5pt（本就对齐，保持 `align-items:center`），真正问题是第三个红绿灯右边缘（约 72pt）与标题文字间距仅约 8pt、文字几乎贴着圆点。将 `.app-titlebar` 左内边距由 80pt 增至 96pt，标题与红绿灯保持 24pt 舒适间距。深浅色双模式真机验证：间距自然、文字与圆点垂直对齐、标题清晰，tsc/fmt/clippy 干净 |
| G28 | 下一代边缘置物架概念设计「棱镜 Edge」（**设计稿已出，待评审，未做原型**） | P2 | 按用户设想（玻璃细条触发、卡片滑入、堆叠悬停抽出、复制吸入鼠标）并进一步发散，产出 4 张高保真状态图（静默/唤出/悬停聚焦/复制吸入）与完整动效规范：玻璃棱平时几乎隐形、唤起亮品牌蓝，卡片实色不透明、悬停景深抽出、复制沿弧形吸入光标并以环形高光替代文字 toast；明确时长/缓动/reduced-motion 与键盘联动等候选交互。文档 `docs/design/edge-shelf-concept.md`，设计图 `docs/design/edge-shelf-01~04*.png`。按反馈修正：玻璃棱收窄到约 5pt 并贴屏幕最右缘（不再悬浮中间），出**平铺**（`edge-shelf-flat.png`，卡片等距不重叠）与**轻微堆叠**（`edge-shelf-stack.png`，相邻约 12% 小幅重叠、内容仍完整）两版对比，待用户拍板排列方式 |
| G29 | ~~置物架隐私与组织设置（忽略名单/暂停/收藏切换/清空）~~ **已完成（2026-12）** | P1 | 把「什么内容进置物架」的控制权交给用户，且全程不拦截系统剪贴板、复制粘贴照常：① **自定义应用忽略名单**——`AppSettings` 新增 `ignored_apps`，watcher 的 `should_skip` 在内置密码类名单之外再合并用户名单（大小写不敏感子串），命中只不写入、不碰剪贴板；② **暂停记录**——内存 `AtomicBool` 隐私开关（不持久化，重启自动恢复，避免长期静音），托盘/面板可扩展；③ **收藏/最近切换**——置物架顶部由「全部/图片/文本」改为「最近/收藏」，符合取用心智；④ **一键清空**——`clear_unpinned` 删除全部未收藏及其图片、保留收藏。新增命令 `add/remove_ignored_app`、`set/is_watch_paused`、`list_source_apps`（从历史来源生成可勾选名单，免枚举进程）、`clear_unpinned`；核心选取/去重/保留逻辑抽纯函数 `retain_pinned`、`distinct_source_apps` 并加 2 个单测。真机端到端验证：暂停时写入剪贴板不记录、恢复后正常记录、忽略名单持久化、手动添加/移除正常，tsc/fmt/clippy 干净、**59 测试通过零弹窗** |
| G30 | ~~边缘置物架视觉再迭代：紧凑小卡片 + Dock 式鱼眼放大~~ **已完成（2026-12）** | P1 | 平铺/堆叠两版均被否决（堆叠「很丑」），落地用户指定的 Dock 式交互：默认一列高信息密度的紧凑小卡片（图标+标题+时间+一行概要），鼠标上下滑动时卡片按离光标距离余弦衰减连续缩放，焦点卡片最大并由**独立浮动详情面板**承载完整内容（来源/完整时间/截图区域或完整正文/颜色块），避免对内容二次变换。新增纯函数模块 `src/shelf/fisheye.ts`（`fisheyeScale` 余弦衰减、`detailOpacity` smoothstep、`isFocused`、`stackOrder`），重写 `ShelfWindow.tsx` 与 `shelf.css`；shelf 窗口加宽到 460pt（右侧 240 卡片列、左侧透明区容纳详情，不裁剪、不飘出），面板打开时 Rust 光标轮询提速到约 16ms 并经 `shelf://pointer` 事件发送视口光标 Y、离开发 null 并约 340ms 自动收起，rAF 内直接写 transform 跟手。真机验证文本/图片详情、自动关闭、深浅色对比均清晰，tsc/clippy 干净、**59 测试通过**，设计图 `edge-shelf-compact.png`、`edge-shelf-fisheye.png`，文档见 `edge-shelf-concept.md` 第 8 节 |
| G31 | ~~窗口自动识别重构：前台应用优先 + 跨 Space 过滤（P0 阻断）~~ **已完成（2026-12）** | P0 | 真机反复误命中：前台拨叶笔记却选中另一 Space 的全屏 Edge（红框上 y=0、下 y≈1050），且单击无反应。先验证 `AXUIElementCopyElementAtPosition` 本可正确命中当前 Space 最前方窗口，但**覆盖窗无法对 AX 命中透明**——`object_setClass` 动态子类化 WKWebView 触发系统断言 `NSDynamicProperties.m (imp != NULL)` 崩溃；改用实例级 `accessibilitySetValue(AXIsIgnored)` 与 AX C API `AXUIElementSetAttributeValue` 虽返回成功，WKWebView 仍自管 AX 树、外部标志对 web content 无效（独立普通 WKWebView 实验可穿透，确认是 wry `WryWebView` 子类不接受）。**放弃 AX 穿透，改纯几何方案**：`CaptureState` 新增 `origin_pid`，start_capture 在激活前记录原前台应用；`hit_test_window` 枚举 xcap 合格窗口（前端 y-down 坐标）后三遍命中——① 原前台应用内含该点的窗口，② 排除"他应用近全屏（覆盖某显示器 ≥95%，即其他 Space 全屏窗）"后的当前 Space 窗口，③ 首个含该点窗口兜底。同时修复单击：pointerdown 先把 detectedRect 存入 `pendingDetectedRef` 再清空，pointerup 的 plain click 用它立即选中并进入 selected 态弹工具栏。删除整个 ax_hit 模块与 make_overlay_accessibility_transparent。独立脚本在真实布局验证：拨叶笔记内多点均 PASS1 命中拨叶笔记（rect 360,100,1200,850）而非 Edge；49 测试通过、fmt/clippy/tsc 干净、进程不崩溃。鼠标悬停/点击手感待真机验收 |
| G32 | ~~窗口自动识别再重构：AX 预构建当前 Space 窗口集 + 运行时纯几何命中（P0 阻断）~~ **已完成（2026-12）** | P0 | G31 的 origin_pid 三遍几何方案真机仍判错，且"前台优先"假设不符合用户"只认鼠标当前位置最前方窗口"的规则。先排查现代系统（macOS 27.3）：窗口字典已无 `kCGWindowWorkspace`，私有 `CGSGetWindowWorkspace` 经 `CGSMainConnectionID` 调用仅返回掩码值（0xFFFF0000）、不可用。**新方案绕开覆盖窗穿透死路**：新增 `src-tauri/src/ax_space.rs`（extern 调用 HIServices，`AXUIElementCopyElementAtPosition` + 沿 AXParent/AXWindow 解析窗口 pid，CF 对象用 Drop 自动释放）；`start_capture` 在**任何覆盖窗 show 之前**调用 `build_current_space_windows()`——枚举 xcap 合格窗口，对每个窗口取中心+4 个 18% 内缩采样点（CG y-up），只要任一点 AX 命中返回该窗口自己的 pid 就保留（天然区分：当前 Space 被遮挡窗口仍有露出点会命中自己、其他 Space 窗口所有点都命中当前 Space 窗口而被排除），按真实 front-to-back 顺序存入 `CaptureState.current_space_windows`。运行时 `hit_test_window` 不再枚举/调 AX，纯几何在缓存列表取第一个含该点窗口，无 per-move 开销。删除 origin_pid、run_hit_test 与 frontmost_pid。**正确性强验证**：临时网格测试在双屏 2444 个点上对比"几何命中"与"AX 直接命中"，存在性 0 不一致（验证后已删测试）；49 测试通过、fmt/clippy/tsc 干净。build.rs 增加链接 ApplicationServices。**真机诊断验证通过**：带 `[diag]` 日志版本实测，拨叶笔记区域 34 次 hitTest 全部命中拨叶窗口（rect 360,100,1200,850），0 次误判 Edge 全屏窗；其他 Space 的系统设置/问题报告/Safari 等候选 5 个采样点全部命中当前 Space 窗口而被正确 drop。验证后已移除全部诊断日志，复跑 fmt/clippy/49 测试/tsc 全绿并重新部署 |
| G33 | ~~修复窗口高亮白框整体上移、底部没包住（坐标方向误判，P0）~~ **已完成（2026-12）** | P0 | 真机现象：窗口能选对，但所有应用的高亮白框相对真实窗口整体上移、底部没包住（用户实拍照片可见白框顶部高出标题栏、底部漏出窗口）。后端 rect、capture 外框、NSImageView、网页 CSS 静态检查全部"正确"，根因长期未定位。**用像素地面真相 + 多 API 坐标普查定位**：① 系统精确截屏（screencapture，无透视）实测拨叶窗口 frame 顶部在 y-down 130、底部 980，与 xcap 报告的 origin y=130 直接吻合；② 红色红绿灯按钮实测像素中心 y-down 153.8，AX 报告值 154，相等；③ AX 点 y=10 命中顶部 MenuBarAgent、y=1070 命中底部 Edge；④ CGWarp 输入值=实际 y-down，NSEvent.mouseLocation 给其 y-up 翻转值。结论：**macOS 27.3 上 xcap `Window.y()`、AX `AXUIElementCopyElementAtPosition`/position、CGWarp 均为 y-down（顶部原点），而旧代码误把它当 y-up，做了 `y = primary_height - (cg_y + height)` 翻转，恰好产生 30pt 上移、底部漏 30pt**。注意 NSEvent.mouseLocation 仍是 y-up，置物架 `cursor_position()` 的翻转正确、保留。**修复**：`build_current_space_windows` 与 macOS 版 `get_window_rects` 删除翻转，直接用 xcap 的 y；移除全部 `[diag]` 日志、删除临时测试 `tests/tn_dump.rs`，更新 ax_space 注释。49 测试通过、fmt/clippy/tsc/前端构建全绿，已重新部署真机验收 |
| G34 | ~~修复本应用主窗/设置窗在前台时拾取穿透、且被它遮挡的其他窗口也无法拾取（P0）~~ **已完成（2026-12）** | P0 | 真机现象：Transnap 设置界面在前台时，鼠标在设置窗上却拾取背后最大的背景窗；修复中又发现前台设置窗一开，被它盖住的其他窗口也全部拾取不到。**两个根因**：① `is_eligible_window` 用 `window.pid()==current_pid` 把本进程所有窗口一律排除（原为防 capture 全屏覆盖窗命中自己），普通主窗/设置窗同 pid 被一起过滤；② 更关键——在本进程内对落在自己窗口内的点调 `AXUIElementCopyElementAtPosition` 会返回 `kAXErrorNotImplemented`(-25208)，独立进程查询同样的点却正常（多轮真机+独立 Swift 对照确认），旧的中心+内缩采样点又恰好全落在前台自己的窗口里，导致自己和被遮挡窗口一起被误删。**最终方案（两遍法）**：先区分本进程窗口与其他窗口——本进程仅保留有显式标题的真实窗口（主窗/工具箱/历史搜索；wry 给未命名辅助窗的默认标题 "Tauri App" 仍被排除，capture 覆盖窗 build 时隐藏不枚举），直接信任、不做 AX 自查询；其他窗口改用 13 个分布到边缘的采样点，跳过被本进程窗口覆盖的点，只在「露出点」上做 AX 验证，命中自己 pid 才保留。这样前台设置窗可拾取，拨叶等被遮挡窗口在露出的边缘也能拾取，其他 Space 的全屏窗仍被过滤。真机确认通过；49 测试、fmt/clippy/tsc 全绿 |
| G35 | ~~置物架视觉重设计：实色面板 + 卡片原地展开 + 景深（废弃独立详情面板）~~ **已完成（2026-12）** | P1 | 用户明确否定 G30「在卡片旁边再显示一个卡片」，要求鼠标移入时**卡片本身在原位置展开、直接显示完整内容**。整体重写 `shelf.css` 替换视觉世界：① **实色不透明面板**（宽 380 贴右缘、左圆角 22、柔和投影，颜色稳定不随背景变化）；② **聚焦卡原地展开**——紧凑内容淡出，`.s-card-expand`（330×268）在同一 footprint 接管、右对齐向左扩展，蓝色 focus ring + 强投影浮起，直接显示完整内容（图片 object-fit contain / 色值色块+等宽值 / 文本全文可滚动）；③ **景深**——有聚焦时相邻卡 opacity .62 + scale(.96) + blur(.6px)，突出单一焦点又保持可辨认。**命中机制重构（关键）**：先发现 native 窗口操作吞同一 run loop 的 IPC（open/close 改先做 native 操作、延迟 80ms 再 emit）、rAF 被饿死（移除回调里的 cancelAnimationFrame、循环持续自调度）；`elementFromPoint` 命中虽能展开，但展开层覆盖大片区域形成自我强化、鼠标移走后焦点无法切换。最终改用**稳定布局坐标**——卡片 `offsetTop`（相对列表固定）+ 列表原生 `scrollTop` 计算内容坐标命中，展开层不参与命中；列表从 transform 滚动改为原生 `overflow-y:auto`，滚动完全交给用户，rAF 基于新 scrollTop 自动重算焦点，并统一列表/正文细滚动条。真机验证：文本/图片/色值三类卡片在 y=400/550/720/780 多位置正确换卡、原地展开、圆角完整、左边距 16px 不溢出，深浅双主题清晰；tsc/fmt/clippy 干净、**49 测试通过** |
| G36 | ~~修复截图文字标注：中文无法上屏、字母重复、副屏误出椭圆（P0）~~ **已完成（2026-12）** | P0 | 真机三个现象：① 标注框选后输入中文无法上屏，全是多个字母叠加的英文；② 输入一个字母会重复多次；③ 继续输入时副屏突然多出一个椭圆形选区。**根因分两层**：副屏椭圆——Rust 端 NSEvent local monitor 在每个 KeyDown 无条件全局 `emit("capture-key")`，Tauri 广播给所有 webview，副屏停在 selecting 的 capture 收到含 `e` 的按键后命中椭圆切换分支；进一步发现前端 `listen` 不传 options 时 target 默认 Any、`match_any_or_filter` 直接放行。中文/重复——受控 `<input value={textDraft.value}>` 配合 composition 期间跳过 onChange，React 状态保持空而 DOM 实为 marked text，重渲染时 React 强制把 DOM value 重置回空，打断 IME，导致每个字母重新 compositionStart、且不产生正常 compositionEnd、composingRef 永久卡死（微信输入法下结束 composition 的 Enter 也带 keyCode 229 被守卫拦截）。**修复**：Rust monitor 改为按 keyWindow 的 windowNumber 匹配对应 `capture-{label}` 后 `emit_to` 定向发送；前端 capture-key 监听显式传 `{ target: getCurrentWebviewWindow().label }` 收窄；InlineAnnotator 改**非受控 input**——移除 `value=` 改 `defaultValue`，React 不再回写 DOM，IME 自由维护 marked text，新增独立 `inputSize` state 控制宽度，confirmText 直接从 `inputRef` DOM 取最终值，composition 事件去掉状态回写。真机验证：英文 test 每个字母仅一次、composition 正常、两次 Enter（先结束 IME 再固化）成功绘制；拼音 ni 空格选首候选 `compositionEnd value=你`、Enter `confirmText value=你` 正确固化中文；全程副屏 capture-1 零 keyHandler、无椭圆。移除全部临时诊断（diag_log 命令/注册、原生 eprintln、前端各 diag），tsc/vite/fmt/clippy 干净、**49 测试通过** |
| G37 | ~~修复文字标注：点新位置旧文字丢失、中文截断、hover 无移动光标（P0）~~ **已完成（2026-12）** | P0 | 真机三个现象：① 在一处输入未确认时点另一位置，原文字消失、跑到新位置；② 文字只显示最后一个字的一半；③ 鼠标移到文字上不显示移动光标。**根因**：① text 工具下点空白直接 `setTextDraft(新空draft)` 覆盖了未确认的旧 draft，旧值未 commit；② 输入框宽度用 HTML `size` 属性按字符数估算，而 size 基于平均半角字符，对全角中文严重偏小，导致末字被裁；③ 光标只在拖动激活时显示 grabbing，缺少 hover 命中检测。**修复**：① 新建 draft 前若已有 textDraft 先调 confirmText 固化当前文字（commitShape 同步入栈），再起新空 draft；给每个 draft 加单调 id 作为 input 的 key，强制重挂载避免 DOM 残留旧值；② 弃用 size，新增 offscreen canvas 用 measureText 按真实字形度量（同字体栈、逻辑像素）得到像素宽度，input 改 style.width，onChange/compositionEnd/聚焦时同步重测；③ 新增 hoverText state，handlePointerMove 在 text 工具空闲时用 hitTestShape 检测是否悬停文字，光标按 grabbing（拖动中）→ grab（悬停）→ text（空白）分级，pointerLeave/切工具时复位。真机验证：test 未确认点 B 位置，test 固化在原位、B 起空输入；单字与多字中文均完整显示、宽度随内容增长；在文字上按下拖动，文字跟随移动且不变形。tsc/vite/fmt/clippy 干净、**49 测试通过** |
| G38 | ~~修复模糊功能失效 + 冻结帧透明/视图层级（P0）~~ **已完成（2026-12）** | P0 | 两个真机问题：① 模糊工具在选区内拖拽后画面毫无变化；② 截屏后看不到任何冻结帧/遮罩/工具栏，透明窗却拦截所有点击。**根因**：① Canvas 2D 的 `ctx.filter="blur()"` 在 Safari/WKWebView 上为 Limited availability（Safari 18–27.3 默认禁用、WebKit Bugzilla 198416/275436 仍开放），在 WKWebView 里只是普通 JS 赋值——不报错、读回还能返回写入值，但绘制结果保持清晰，旧 drawBlur 因此完全无效；② ScreenCaptureKit 帧是 3840×2160、`kCGImageAlphaPremultipliedFirst` 预乘 ARGB 且**不带 color space**，直接 `initWithCGImage` 产生的 NSCGImageSnapshotRep 在该 overlay 窗口不合成，导致整窗透明。**修复**：① drawBlur 重写为不依赖 ctx.filter 的**软件盒式模糊**——从 base 的 2D context 用 getImageData 读取目标矩形向外扩展 radius 的采样区（clamp 到画布边界保证边缘柔化），在两个 Uint8ClampedArray 间跑三次「水平盒模糊→垂直盒模糊」（滑动窗口求和、边缘 clamp、4 通道），再 createImageData 只把目标矩形 putImageData 回画布；② 先给帧 `new_copy_with_color_space(sRGB)` 归一化色彩，再用 block-based `NSImage imageWithSize:flipped:drawingHandler:`（替代已弃用的 lockFocus），在 drawing handler 里取当前 NSGraphicsContext 的 CGContext 用 `CGContextDrawImage` 栅格化（无需 CTM 翻转，加了反而垂直颠倒）；同时把承载冻结帧的 NSImageView 恢复为 `addSubview:positioned:Below`，使其位于 WKWebView 之下，避免不透明图盖住上层选区/工具栏。真机验证：模糊选粗强度在选区内拖拽，区域内平滑模糊、文字图标不可辨，区域外文字清晰、边缘自然过渡，撤销按钮随之启用；冻结帧清晰显示、框选后蓝框+8 手柄+尺寸标签+完整工具栏齐全。移除全部临时诊断（pdump、dump_frame_views 命令及注册、cgcheck），tsc/vite/fmt/clippy 干净、**49 测试通过** |
| G39 | ~~加固形状选区：防止椭圆态残留到新框选（P1）~~ **已完成（2026-12）** | P1 | 真机排查「形状工具矩形模式下偶发选区级蓝色大椭圆」：代码穷举确认 `shape` 仅 4 处变更——初始 rect、loadFrame/dismiss 重置 rect、E 键切换，椭圆只能由 E 键触发；Rust 按键已在 G36 改为按 keyWindow 定向 `emit_to`，鼠标事件不触发。最新代码下经干净框选、进入 annotate、画形状、快速切换、综合复现等多轮真机均无法复现椭圆（历史 n0/n1 为修复前/孤立时序事件）。**防御加固**：在 handlePointerDown 走「选区外新建框选」路径时，若 `shapeRef` 非 rect 立即重置为 rect，保证任何新框选恒为矩形、椭圆态不残留；用户框选后按 E 切椭圆的正常流程不受影响。真机验证：框选→矩形、E→椭圆、椭圆态重新框选立即回矩形、进入 annotate 画形状与画笔均正常；tsc/vite/fmt/clippy 干净、**49 测试通过**（OCR 用例曾因 Vision 服务密集调用瞬时报 CRImageReaderError，等待后重跑通过，与本次改动无关） |
| G40 | ~~截图界面全按钮常用场景逐项真机核验~~ **已完成（2026-12）** | P0 | 不满足于「能点」，按真实使用流程对 16 个按钮逐一真机核验，结论全部满足使用需求：**标注组 9 项**——矩形/箭头/画笔/序号/文字/高亮/马赛克/模糊/橡皮擦，形状描边清晰、二级栏（12 色/粗细/撤销重做）齐全，高亮半透明可辨文字，马赛克为像素化方块、文字不可辨，模糊为软件盒式模糊（区内平滑、区外清晰、边缘自然），橡皮擦可完整擦除已画标注；**工具组 3 项**——取色点击即复制 HEX 到剪贴板（实测 #FFFFFF），测距虚线+标签显示 381px 与理论值 sqrt(350²+150²)≈380.8 吻合，OCR 弹出「提取文字」面板、识别准确且可编辑可复制；**动作组 4 项**——关闭直接退出且不改剪贴板，贴图生成圆角悬浮置顶窗（所见即所得），保存写入 `图片/Transnap/transnap-<时间戳>.png`（实测 1300×900 与选区一致、无弹窗），复制写入剪贴板 TIFF/PNG/JPEG/GIF 等多格式。核验中澄清「框选偏移」为测量脚本误读边框外边缘（边框约 6pt 跨逻辑边界），框选本身无 bug。测试产生的贴图已关闭、临时脚本均在 /tmp 不入库，源码工作区干净 |
| G41 | ~~根治取色/测距清空标注系统性 bug~~ **已完成（2026-12）** | P0 | 真机诊断确认两层根因，均为通用路径而非取色独有：**① 卸载时序**——React 19 先深度卸载子 DOM（把组件内 JSX canvas 的 ref 置 null），再执行 effect cleanup，旧 commit 读 `canvasRef` 拿到 null 直接返回，标注无法烘焙回父组件。重构 commit 改为从手动创建、非 React 管理的离屏 `baseRef` canvas + `shapesRef` 新建离屏 canvas，调用 `render()` 重绘再导出 PNG，cleanup 时仍可靠拿到。**② 原生帧不更新**——macOS 路径下 webview 透明、画面来自底层 NSImageView 冻结帧，而更新该帧的命令仅初始抓帧时调用，前端无入口；即使 onFinish 写入带标注 PNG，原生层仍显示不含标注的初始帧。新增 Tauri 命令 `update_native_frame`（PNG→NSBitmapImageRep 解码→CGImage→block 栅格化 NSImage→setImage），onFinish 时定向回写。真机回归：框选→画矩形→点取色/测距/Esc 三条路径，红色矩形均完整保留且正确进入对应模式；tsc/cargo check/fmt/clippy 干净、49 测试通过。诊断期临时命令（diag_log/eval_capture 及前端日志）已全部清理 |
| G42 | ~~修复标注后画面放大/模糊、二次截屏更黑没挖空~~ **已完成（2026-12）** | P0 | 针对用户反馈的偶发问题，从代码层面定位两个确定性缺陷并修复：**① 帧回写拉伸（放大/模糊根因）**——G41 的 onFinish 把**选区大小**的标注 PNG 直接交给全屏 NSImageView，后端用全屏 content.bounds 栅格化，导致选区内容被拉伸铺满整个屏幕（按 Esc 看到画面放大、插值柔化）。新增前端 `composeFullFrame`：先把全屏原始帧 putImageData，再在选区物理坐标处 drawImage 标注后的选区 PNG，导出**全分辨率全屏 PNG** 再回写，尺寸位置正确、无放大无软化。**② 孤儿 overlay（更黑/冻结两次/没挖空根因）**——抓帧线程的 present 主线程闭包没有校验会话是否已结束，若用户在抓帧等待期间按 Esc，闭包可能在窗口 hide 之后才执行、把窗口重新显示，留下可见但失活的全屏 overlay，下次启动两层叠加（更黑、挖空被旧层挡住）。present 闭包开头加 `active` + `generation` 双重校验，会话已结束则直接 return 不显示。真机验证：Esc 后回到正常 selected 不放大、矩形位置正确且清晰；6 轮快速触发/退出 + 抓帧中立即 Esc 的竞争测试，结束后均无残留全屏窗口；tsc/fmt/clippy 干净 |
| G43 | ~~修复取色/测距切换时标注闪烁、模式被打回~~ **已完成（2026-12）** | P0 | 真机时序诊断定位两个关联缺陷：**① 模式被打回**——G41 的 onFinish 里写死无条件 `setPhase("selected")`，日志显示点击取色后 9ms 内 phase 进入 picking，onFinish 立刻把它打回 selected，「取色 active」只是 hover 浅灰背景+残留坐标气泡的假象，测距同理。**② 切换闪烁**——InlineAnnotator unmount 时 canvas 同步从 DOM 移除，立即露出底层无标注初始帧，而含标注的新帧要等异步 composeFullFrame（全分辨率 3840×2160）+ invoke + 栅格化，实测窗口约 600ms，标注消失再出现即「闪一下」。重构为统一 `leaveAnnotate(target)`：先 commit 拿标注 PNG，经幂等的 `applyCommittedPng`（用 annotateFlushedRef 标记防重复）回写含标注全屏帧到底层，**await 帧回写完成后再 setPhase**，canvas 移除时露出的已是相同含标注帧、无缝无闪烁；onFinish 简化为 unmount 幂等兜底，commitAnnotations 复用同一标记。真机验证：画矩形后点取色/测距，0.4s 与 1.6s 均稳定停在对应模式、红矩形全程保留，实际取色剪贴板得到正确 HEX；49 测试通过，tsc/fmt/clippy 干净 |
| G44 | ~~橡皮擦交互升级：保留对象式删除 + 悬停目标高亮~~ **已完成（2026-12）** | P1 | 先澄清橡皮擦本质：现有逻辑在 pointerdown 时从最上层往下找第一个 `hitTestShape` 命中对象并整体 splice，一次点击删一个完整对象、无连续擦除，是「对象选择删除」而非用户以为的「按轨迹擦像素」；其独特价值是 undo 只能按绘制时间倒序删，橡皮擦能不按顺序精准删任意对象且不影响其他标注。经确认保留该工具、否决「沿轨迹擦像素」（栅格化、破坏对象可编辑性、实现重）与「移除」，改为增加悬停目标高亮。**新增**：annotate.ts 的 `getShapeBounds`（各类型几何包围盒，与 hitTest 几何一致）、`drawEraserHighlight`（红色 #ef4444 圆角框+shadowBlur 发光，pad=7），renderShapes/render 支持 highlightIndex；InlineAnnotator 新增 eraserHoverRef，handlePointerMove 做 topmost 命中检测、目标变化才 repaint，删除后与工具切换/onPointerLeave 负责清除高亮。真机验证删除逻辑正确：点矩形边成功删除、点空心矩形中心不命中（符合预期）。悬停高亮的实际触发与 shadowBlur 发光效果因合成 CGEvent 无法触发 WKWebView pointermove，自动化无法验证，需用户真机移动鼠标确认；临时诊断命令（diag_log/eval_capture）及前端埋点已全部清理，49 测试通过，tsc/fmt/clippy 干净 |
| G17 | 贴图分组 | P3 | 大量贴图的组织 |
| G18 | GIF 贴图（含调速/逐帧） | P3 | 动态参考 |
| G45 | ~~根治冻结/挖空奇偶交替 + 橡皮擦沿元素边缘高亮~~ **已完成（2026-12）** | P0 | **① 冻结/挖空交替根因**：真机成套时序日志确认，当 overlay 是 key window 且 WKWebView 为 first responder 时，同一个物理键会被处理两次——一次经 native focus monitor 转发为 `capture-key`，一次由 WKWebView 自己投递 DOM keydown（两路间隔实测 1–17ms，真实独立按键均 ≥61ms）。selected 阶段按 Esc 即两次 `finish()`→两次 `cancel_capture`→两次 `dismiss_capture`，重复的 `capture-dismiss` 干扰窗口复用的合成状态，导致下一次会话两层 dim 叠加（更黑/像冻结两次）、选区洞丢失（dimBlocks 退化为单个全屏块），并因状态翻转呈奇偶交替。**修复**：在统一键盘入口加 50ms 去重（key+四修饰键指纹），同一物理键的第二路副本直接丢弃，native 与 DOM 两路都保留以兼容 key window 丢失场景；修复后 dismiss 严格 1 次、前端重置 2 次（每 webview 一次）。**② 橡皮擦沿边高亮**：废弃 G44 的矩形包围盒（删除 ShapeBounds/getShapeBounds/drawEraserHighlight），新增 `highlightShapeOutline`，按形状自身几何路径描红 #ef4444 + shadowBlur=12 发光——rect 描矩形、ellipse 走椭圆路径、pencil/lineStrip 沿点连线、arrow 复用 drawArrow、number 沿圆、highlight/mosaic/blur 描区域边界、text 无路径则红色发光重绘字形，线宽不低于 3。真机连续多轮（含历史故障偶数轮）框选挖空与 dim 全程正常、无卡顿；49 测试通过，tsc/fmt/clippy 干净，所有临时诊断日志与 frontend_log 命令已移除。橡皮擦悬停发光的实际视觉因合成事件无法触发 WKWebView pointermove，需用户真机移动鼠标确认 |
| G46 | ~~置物架去面板背景 + 克制鱼眼放大~~ **已完成（2026-12）** | P1 | 否定 G35 的实色面板 + 原地大展开层（330×268 遮挡邻卡、面板背景回归），恢复 #228 透明形态：`.shelf-panel`/`.shelf-root`/`.shelf-list` 全透明、无边框、无阴影、`overflow:visible` 不裁剪，不透明卡片靠自身抬升阴影直接浮在桌面，垂直浏览改 transform translateY（keepInView）而非原生滚动；恢复 `fisheye.ts` 与独立浮动详情面板（212×236，right:240 向左扩展）承载完整内容。**鱼眼调克制**：MAX_SCALE 1.32→1.18、FOCUS_SCALE 1.2→1.1、RADIUS 240→200，焦点卡放大不侵入 9px 间隙、不遮挡相邻卡片。真机验证文本/图片卡片详情、无背景浮动、放大克制无遮挡；49 测试通过，tsc/fmt/clippy 干净 |
| G47 | ~~置物架手风琴原地展开（废弃独立详情面板与鱼眼）~~ **已完成（2026-12）** | P1 | 用户不想要鼠标移近时左侧再跳出独立卡片，要求完整内容在「一个卡片里」显示全，且不要鱼眼。废弃 `fisheye.ts` 与浮动 `.s-detail-panel`，改为卡片内手风琴：每张卡片始终挂载 `.s-card-detail`，聚焦时用 CSS `grid-template-rows: 0fr→1fr` 在原地平滑向下展开（宽度不变，图片 contain 184 高 / 文本 max-height 184 滚动 / 颜色块），聚焦卡蓝色描边、背景提亮，收藏星标移入展开区。**关键：展开在正常文档流内（非 absolute 覆盖），下方卡片被平滑推开、始终完整可见，彻底规避 G35 的遮挡问题。** 命中改为「中心距最近」而非严格区间命中，鼠标经过 9px 间隙也保持稳定焦点、不闪烁；保留 translateY keepInView 把展开卡保持在视野内。真机验证图片卡片展开/收回、邻卡让位无遮挡；49 测试通过，tsc/fmt/clippy 干净，所有诊断已移除 |
| G48 | ~~冻结帧保留窗口阴影（#259）~~ **已完成（2026-12）** | P0 | 用户反馈一启动截屏，各应用窗口的投影阴影全部消失、窗口边缘看不清，要求像素级原样冻结。全帧差异图证实：旧 SCK 单帧接口（`SCScreenshotManager::capture_image` + `SCStreamConfiguration`）在当前系统不渲染窗口阴影，阴影区被洗成接近纯白（亮度恒定 253、无暗化曲线），且显式 `ignores_shadows_display=false` 也无效；此前误判「阴影已保留」实为前端 `dim-block` 深色遮罩造成的暗化。**修复**：启用 SCK `macos_26_0` feature，新增 `is_macos_26_or_later()`（NSProcessInfo 运行时判断），macOS 26+ 改走新接口 `SCScreenshotConfiguration` + `capture_screenshot`，设 `ignore_shadows=false`，取 `sdr_image`；macOS 14/15 保留旧接口（新 API 不可用的系统限制），失败仍回退 xcap。新接口返回同一 `CGImage` 类型，下游 NSImageView/overlay 显示链路零改动。实测生产捕获函数产出帧与系统截图逐点一致（阴影最暗 151 对 151、整条渐变曲线一致），新接口耗时稳定约 36ms 与旧路径持平；49 测试通过，fmt/clippy 干净，全部临时诊断物（调试命令、两个 dump 函数、dump 测试、红色调试按钮）已移除。真实快捷键（Cmd+Shift+X）路径因合成事件无法触发 Carbon 热键，最终需用户真机按快捷键验收 |
| G49 | ~~取色复制后增加已复制反馈~~ **已完成（2026-12）** | P2 | 用户反馈取色器点击后无任何提示，不知道是否复制成功、复制了什么。原逻辑 fire-and-forget 调 `copy_text_to_clipboard` 且 `.catch` 吞掉结果，无成功反馈。改为：先取出 hex，复制成功后 `toast.success(`已复制 ${hex}`)`（带绿色对勾、显示具体颜色值，1800ms 自动消失），失败 `toast.error("复制失败")`；复用现有纯 DOM toast 组件，不新增依赖。真机通过临时调试按钮在真实 WKWebView 中验证 toast 正确渲染、文案与颜色值准确；49 测试通过，tsc/fmt/clippy 干净，临时按钮已移除。完整取色入口（快捷键→框选→取色）仍需用户真机顺带确认 |
| G50 | ~~取色复制 toast 提示增强（更醒目）~~ **已完成（2026-12）** | P2 | G49 上线后用户反馈复制提示「不是很明显」。诊断旧样式问题：半透明玻璃质感（`rgba(255,255,255,0.72)` + `backdrop-filter: blur(22px)`）在复杂背景上对比度不足、字号偏小（13px）、贴底（26px）。**改造（仅 toast.css，逻辑零改动）**：浅色与深色统一改为实色不透明——浅色主块 `#ffffff`、深色 `#262932`，删除全部 `backdrop-filter` 与 inset 高光；字号 13→15px、加 `font-weight:600`，图标 18→22px，圆角 12→14，padding/gap 加大；阴影强化为双层大投影（浅色 0.22 透明度、深色 0.5），容器上移（bottom 26→42）、max-width 520→560；error 态同步实色化（浅色 `#fef2f2`、深色 `#3a2727`）。真机在真实 WKWebView 验证：实色白胶囊+绿色对勾+「已复制 #3B82F6」清晰醒目、任意背景上对比充分；49 测试通过，tsc/fmt/clippy 干净，临时加长时长与调试按钮均已还原移除 |
| G51 | ~~应用常驻：Cmd+Q/Dock 退出转纯菜单栏，托盘退出为唯一真退出（#260）~~ **已完成（2026-12）** | P1 | 用户反馈从 Dock 退出后菜单栏托盘一起消失、进程彻底终止。现状侦察：点主窗口红叉已是 `on_window_event` 里 `prevent_close`+`hide`（窗口隐藏、App 常驻），但 Cmd+Q / Dock 右键「退出」是系统级终止，结束整个进程。读源码定位根因：tao 的 AppDelegate（`TaoAppDelegateParent`）未实现 `applicationShouldTerminate:`，`NSApplication.terminate` 走系统默认直接终止，根本不经过 Tauri 的 `RunEvent::ExitRequested`（实测该事件不触发、`prevent_exit` 无效）。**方案（用户拍板方案 A）**：用 objc2 运行时在 setup 主线程给 tao 现有 delegate 动态 `class_addMethod` 补 `applicationShouldTerminate:`（类型编码 `q@:@`）——托盘真退出（`REAL_EXIT` 原子标志，仅托盘「退出」经 `request_real_exit` 置位）返回 `NSTerminateNow=1` 放行；其他退出返回 `NSTerminateCancel=0`，同时隐藏主窗口、激活策略切 `Accessory`（Dock 图标消失、进程与托盘保留）。从托盘打开设置/工具/历史或 Reopen 时切回 `Regular` 恢复 Dock 图标与焦点（策略切换统一在主线程执行）。真机验证：① osascript quit / Cmd+Q 后进程保留、窗口隐藏、Dock 图标消失、托盘保留；② `open` 触发 Reopen 后 Dock 图标与窗口恢复并聚焦；③ 新增单元测试 `terminate_handler_honors_real_exit_flag` 验证标志位返回值（真退出 1 / 普通退出 0）。50 测试通过，tsc/fmt/clippy 干净，全部临时诊断日志已移除。托盘图标点击在当前自动化环境无法可靠展开，托盘「退出」的真机点击最终需用户手动确认 |
| G52 | ~~置物架优化：触发条位置设置页 + 触发条明显化 + 手风琴先快后慢（#261）~~ **已完成（2026-12）** | P2 | 用户反馈三点：① 边缘触发条位置没写进设置页、无法调整；② 触发条太淡几乎看不见；③ 手风琴展开把邻居往下推的动作太快。**方案（用户拍板）**：位置做垂直上/中/下三档、保持右边缘，设置页新建「置物架」标签。**实现**：config 新增 `shelf_edge_position`（top/center/bottom，默认 center，serde default 兼容旧配置）；新增 `edge_origin_y` 统一三档定位，`create_edge_window` 读取配置定位；新增 `reposition_shelf_edge` 命令不重建窗口即时 `set_position`，设置页三档切换时 invoke 并经现有 debounce 自动保存。**真机验证发现并修复一个实现缺陷**：原 edge 窗口高 620、竖条在窗口内 flex 居中，移动窗口时竖条视觉位置与三档不符（靠上目标 26 实测竖条在 304）。改为窗口高度贴合竖条（新增 `EDGE_HANDLE_HEIGHT=80`，竖条 CSS 高度 100% 填满窗口），窗口位置即竖条位置；又实测系统对无装饰窗口顶部有最小原点约束（约 30 逻辑点），将 `EDGE_MARGIN` 设为 30 使三档全部精确且上下对称。最终真机实测：靠上 30、居中 500、靠下 970，逐点精确。**明显化**：竖条 3px/52px 淡灰（opacity 0.4）改为 5px/80px accent 蓝、opacity 0.85（hover 1），窄窗口内隐藏会被裁剪的横排 chevron。**动画**：手风琴 `grid-template-rows` 0.26s 改 0.4s、曲线改 `cubic-bezier(0.16,1,0.3,1)`（easeOutExpo，起步快收尾绵），列表平移 0.2s 改 0.32s 同曲线，`keepInView` 等待定时 280 同步改 420。50 测试通过，tsc/fmt/clippy 干净，无调试残留。动画「先快后慢」的主观手感与托盘项仍需用户真机确认 |
| G53 | ~~置物架触发条长度自定义 + 热区严格对齐（#262）~~ **已完成（2026-12）** | P2 | 用户反馈：触发条写死 80 太短，希望长度可自定义；且「鼠标不在条上也会触发」，要求热区跟着条长度走。**方案（用户拍板）**：设置页置物架标签新增滑块，连续调节，范围 60–480 逻辑点、步进 2、默认 80。**实现**：config 新增 `shelf_edge_length`（f64，默认 80，serde default 兼容旧配置）；删除写死的 `EDGE_HANDLE_HEIGHT`，改为 `EDGE_MIN_LENGTH=60`/`EDGE_MAX_LENGTH=480` 常量；`create_edge_window` 读取配置并 clamp 后作为窗口高度；新增 `resize_shelf_edge` 命令不重建窗口，先 `set_size` 再按当前档位 `edge_origin_y` 重算 `set_position`，保证变长后位置仍正确。前端类型 `shelfEdgeLength`、`changeShelfLength`（取整+clamp，invoke 成功后 patch 并经现有流程自动保存），滑块带 accent 填充进度与数值显示。**热区对齐**：强制「窗口=可见条=热区」三者同一高度——窗口高度即 `shelf_edge_length`，可见蓝条 `.edge-handle::before` 与 `.edge-handle` 均 `height:100%` 填满窗口，轮询 `window_frame`/`point_in_frame` 直接用窗口 frame，光标在条外不命中、不展开。**真机实测**：滑块实时 resize（80→82 窗口同步、bottom 自动上移），长度 184 时三档逐点精确——靠上 30、居中 448=(1080-184)/2、靠下 866=1080-184-30；配置持久化正确。验收后已恢复默认 80/靠下。50 测试通过，tsc/fmt/clippy 干净，无调试残留。条外不触发的实际手感待用户真机确认 |
| G54 | ~~置物架触发条三项滑块化 + 面板离开即关 + 通屏滚动（#263）~~ **已完成（2026-12）** | P2 | 用户三项诉求：① 触发条的**长度、屏幕右侧垂直位置、粗细**全部改成滑块，拖动实时生效、随时看到效果；② 面板热区严格收窄到卡片本身，鼠标移出卡片立即关闭、在卡片外上下移动不再跟着切换展开；③ 面板**上下通屏**，超出一屏的卡片可滚轮向下查看。中途用户明确澄清：**hover 自动展开（手风琴）必须保留**，强调的是「整个列表面板没有通屏」。**配置层重构（config.rs）**：删除枚举型 `shelf_edge_position`，新增 `shelf_edge_origin`（0–1 垂直位置比例，默认 0.5 居中）与 `shelf_edge_thickness`（粗细逻辑点，默认 5），保留 `shelf_edge_length`；struct 带 `camelCase + serde default`，旧 `shelfEdgePosition` 字符串作为未知字段被忽略、新字段缺失安全回退，不会解析失败。**后端（lib.rs）**：`SHELF_WINDOW_WIDTH` 460→240 贴合卡片列（窗口宽=热区，鼠标向左移出即 outside，根治「在卡片左侧透明区上下移动仍命中展开」）；删除写死 `EDGE_WIDTH=8`，新增粗细边界 3–16；`edge_origin_y` 改按比例计算（track 在上下 margin 30 之间，origin 0 贴顶/1 贴底/0.5 居中，长度变化时比例保持不越界）；`reposition`/`resize` 两命令合并为单一 `update_shelf_edge(length, thickness, origin)`，先 `set_size` 再 `set_position`，任一滑块一次原生调用完成；`create_shelf_window` 改通屏（高=逻辑屏高、y=0）；打开态轮询 16→50ms、删除驻留延迟 340ms。**真机发现并修复交互缺陷（explicit 标志）**：按钮打开的面板会因点击后鼠标停在按钮上（outside）被「离开即关」立即关掉。`ShelfState` 新增 `explicit`：hover 模式（edge 进入/轮询命中 edge，explicit=false）outside 立即关；显式模式（托盘/快捷键 `toggle_shelf`、工具箱按钮 `open_shelf_window`，explicit=true）outside 只复位焦点不自动关。**前端**：设置页置物架 tab 改三个 form-card 滑块（位置 0–100% step1、长度 60–480 step2、粗细 3–16 step1），统一 `applyShelf_edge` clamp 后 invoke，带 accent 填充与实时数值；ShelfWindow 保留 pointer 监听与手风琴，列表从 transform 平移改为原生 `overflow-y:auto` 滚动容器、`keepInView` 改操作 `scrollTop`；edge 蓝条 `width:100%` 填满窗口；header 新增显式关闭按钮（`shelf_close`，并排除拖拽区）。**真机实测**：初始 shelf 1680,0,240×1080 通屏、edge 1915,500,5×80；滑块联动数值精确（粗细 5→12 窗口宽变 12 贴右、位置 50%→80 y=782、长度 80→200 h=200 y=686），每次调整均「已保存」并持久化；CGEvent 真机确认 hover 触发、手风琴展开、移出卡片立即关闭、按钮显式打开后移走鼠标保持；原生滚轮向下能看到底部卡片。50 测试通过，tsc/fmt/clippy 干净，无调试残留，测试后已恢复默认 50%/80/5。关闭按钮的真实鼠标点击与手风琴手感待用户真机最终确认 |
| G55 | ~~置物架卡片美化：紧凑颜色卡 + 图片自适应高 + 文字排版（#264）~~ **已完成（2026-12）** | P2 | 用户四项诉求：① 卡片整体美化、折叠态标题/摘要被硬截断导致**关键信息看不全**；② **取色（HEX）卡片太大**——内容只有一小块却占 184px 高、且 head 与 detail 重复显示 hex；③ 图片卡片高度应**按图片实际尺寸自适应、但设最大高度**，不要写死 184px；④ 文字内容排版要好看。**前端重构（ShelfWindow.tsx + shelf.css），不动 Rust 与手风琴/pointer 驱动机制**。**去硬截断**：`deriveTitle`/`deriveSummary` 删除 `slice(0,18)`/`slice(0,28)` 字符截断，改由 CSS 按真实列宽控制——标题保持单行省略，摘要从单行改为**两行**（`-webkit-line-clamp:2`，行高 1.45），长 URL/长句的关键信息不再被固定字数切掉；单行文本（如 hex）不再产生多余摘要。**颜色卡片紧凑化**：新增 `.s-card-swatch`（18×18 真实色块）在 head 替换类型图标，色块+hex 一行完整表达，卡片加 `is-color` 类、detail 体渲染为 `null`（grid 行恒为 0，不再展开、无 184px 空白）；删除旧 `.s-card-color`/`.s-card-color i`/`.s-mono` 样式。颜色卡不展开，其收藏入口移到 head：新增 `.s-fav-head` 星标按钮，默认隐藏，hover（is-focus）时与时间戳原位淡入淡出切换（时间淡出、星标淡入），复用同一 `togglePin`。**图片自适应**：`.s-card-media` 去掉固定 `height:184px`，改 `height:auto` 按自然宽高比撑开、`max-height:240px` 封顶，配合 `width:100%`+`object-fit:contain`，横图矮、竖图高但均不超高；加载占位 `.s-card-loading` 从 184px 收窄到 72px。**文字排版**：`.s-card-text` 加内边距与 `var(--shelf-detail)` 浅灰底、圆角 9px 与 head 区分，行高 1.55→1.6，`max-height` 184→220，长文本/URL 经 `word-break:break-word` 自动换行不溢出。**真机实测**：颜色卡 head 一行色块+hex、hover 出现星标且不增高；图片卡横图按自然比例变矮、展开流畅；文字/链接卡浅灰底圆角、多行与长 URL 换行清晰；手风琴 hover 自动展开与离开即关保持正常。50 测试通过，tsc/vite/fmt/clippy 干净，无调试残留。颜色卡星标真实点击与整体主观手感待用户真机确认 |
| G56 | ~~修复截图重复入库 + 图片卡去除 OCR 文字摘要（#265）~~ **已完成（2026-12）** | P2 | 用户反馈：① 一次截图却出现**两张卡片**（「豆包截图」+「截图」，内容一模一样、均为"刚刚"）；② 截图卡片下面带了一段文字，用户认为截图就该是图、不该有文本。**根因（经 items.json 取证坐实）**：截图完成走 `copy_capture_png`，一边 `write_png_to_clipboard` 写系统剪贴板、一边后台 `insert_image(..., None)` 存一条（来源为空→标题「截图」）；而剪贴板监听每秒轮询，`get_image` 读到刚写入的图、判定为新内容，又 `insert_image(..., frontmost_name())` 存一条——此时覆盖窗已关闭、前台恢复，来源名随轮询时前台在「豆包/Transnap Debug」间漂移。两条 OCR 字数相同、是同一张图。**修复一：自我指纹抑制（clipboard_watch.rs + lib.rs）**。新增静态 `SELF_IMAGE_FPS`（指纹→标记时刻的队列，5 秒过期、自动清理），`mark_self_image(bytes)` 标记、`take_self_image(fp)` 消费式命中；在底层 `write_png_to_clipboard` 拿到最终 RGBA pixels 后立即标记（与监听 `get_image` 读回的是同一 RGBA，指纹一致），覆盖所有写图路径（`copy_capture_png`、`copy_png_to_clipboard`）。监听图片分支入库前先 `take_self_image`，命中即跳过，外部真实复制照常记录。**修复二：图片卡不显示文字摘要（ShelfWindow.tsx）**。`deriveSummary` 对非 text 类型一律返回空，图片卡折叠态只剩标题+时间、hover 只展开图片；OCR 仍在后台识别并写入 `ocr_text`，全文搜索能力不受影响（历史窗口本就用缩略图、无 OCR 摘要，方向一致）。**真机实测**：修复前每截图 +2 条，修复后连续观察条目数稳定只 +1（489→490），再等待确认无延迟补录，新增记录仅一条来源为空的 image；置物架图片卡折叠态干净无文字、hover 展开仅图片，颜色卡与文字链接卡正常。50 测试通过，tsc/vite/fmt/clippy 干净，无调试残留。历史 items.json 中存量的成对重复记录是否清理待用户决定，未擅自删除 |
| G57 | ~~置物架清空入口 + 文字标题显示来源应用（#266）~~ **已完成（2026-12）** | P2 | 用户三项诉求：① 置物架面板加「清空」；② 复制的文字标题显示来源应用名；③ 询问截图应用名是否来自窗口拾取。**原理澄清（口头）**：窗口拾取 `hit_test_window` 只返回窗口矩形（x/y/w/h/layer）、不含应用名，仅用于框选时自动识别窗口区域；卡片应用名来自 `source_app`，由 `frontmost_name()`（active-win-pos-rs 取系统当前前台应用）在操作发生时写入，并非窗口拾取读的。Transnap 自身截图路径 `insert_image(..., None)` 来源传空，故那条标题仅「截图」。**清空（复用现有命令）**：后端 `clear_unpinned` 与设置页入口本就存在，本次在置物架 header（标题与关闭之间）加「清空」按钮调它，按返回数 toast「已清空 N 条，收藏已保留」并刷新；命令删除所有未 pin 记录及其图片、保留收藏。**文字标题（仅前端，数据已带 source_app）**：`deriveTitle` 重构为颜色卡优先返回 hex；普通文字有来源返回「${来源}文本」（如「豆包文本」）、无来源回退首行；图片「${来源}截图」。`deriveSummary` 改为仅普通文字返回完整内容（CSS 两行 clamp 承接，因标题不再是首行），颜色/图片返回空。**真机实测（先备份后恢复，未动真实数据）**：收藏 2 条后点清空，toast「已清空 490 条，收藏已保留」，仅剩 2 条 pin、未收藏清零、孤儿图片同步删除；恢复后 491 条历史完整。50 测试通过，tsc/vite/fmt/clippy 干净，无调试残留。「来源文本」命名与清空是否需二次确认用户可否决 |
| G58 | ~~根治截图偶发多层灰屏不挖空 + 确认重复入库（#267）~~ **已完成（2026-12）** | P2 | 用户反馈快速连续截图时偶发**整屏灰遮罩、选区不挖空**（含鼠标指针、窗口阴影消失、边缘看不清），并怀疑仍有重复入库。**取证**：items.json 定位三张灰屏图（同一屏幕不同时刻、间隔数分钟、字节哈希互异），像素量化确认灰遮罩即 dim-block（rgba(15,23,42,0.55)）、框内框外同灰无挖空；红框精确为 #ef4444（annotate.ts 形状/橡皮擦高亮色，非蓝色检测框）。合成路径已排除前端自加遮罩——灰遮罩必然来自抓帧（SCK 抓的帧本身含 overlay）。**根因**：抓帧 filter 用 `with_excluding_windows(&[])` 不排除任何窗口、仅依赖 overlay 此刻恰好隐藏；而 focus monitor 的鼠标移动分支不检查 `isVisible()`，在窗口复用 / webview 尚未重置的时序下，可能把本应隐藏的 overlay 重新 `makeKeyAndOrderFront`，使 dim/红色高亮被画进正在抓取的帧。**修复一（治本，时序无关，capture.rs）**：抓帧时从 SCShareableContent 筛出本进程（pid 相等）的全部窗口，经 `with_excluding_windows` 排除——无论 overlay 是否被盲目置顶、webview 状态是否残留，冻结帧都只含真实桌面、永不入镜工具 UI；其他应用窗口阴影仍由 `with_ignore_shadows(false)` 保留。**修复二（第二道防线，lib.rs）**：focus monitor 重排前加 `window.isVisible()` 条件，隐藏窗口绝不重新置顶，正常多屏跨屏切 key 不受影响。**重复入库核验**：临时往返测试证明 arboard 写图→读回 RGBA 字节完全一致（指纹抑制前提成立，测试已删）；全量分析 items.json 确认 G56 修复后时间接近的图片重复对为 **0**，历史重复均为修复前存量、当前机制有效。**真机实测**：overlay 正常显示、窗口内容与边缘清晰、阴影保留，无重复冻结/工具 UI 入镜，运行日志无错误。50 测试通过，tsc/vite/fmt/clippy 干净，所有 G58 临时诊断/复现代码与按钮已清理 |
| G59 | ~~置物架截图时保持不关闭 + 卡片单一 body 自然展开（#268）~~ **已完成（2026-12）** | P2 | 用户两类诉求：① 置物架打开时启动截图，置物架会自行「跑过去」（关闭）；② 废弃文本卡「摘要 + 独立全文模块」两段式，要求摘要自然展开为全文。**根因（诉求一）**：`shelf_poll_step` 由后台 watcher 每 50/90ms 用全局鼠标位置做命中，全屏 overlay（NSScreenSaverWindowLevel）接管指针后，轮询判定指针「离开 panel frame」，把 hover 展开的面板 `close_shelf_internal` 关掉；该函数原本只看 `is_open()`、不看 capture 是否 active。**修复（lib.rs）**：`shelf_poll_step` 开头先读 `CaptureState.active`，capture 期间直接 return，不做任何展开/关闭判断，置物架状态保持、截图结束后恢复。**卡片重设计（ShelfWindow.tsx + shelf.css）**：删除 `deriveSummary` 与 `s-card-summary`、`s-card-detail`（grid-rows 两段式），改为每个非颜色卡一个 `s-card-body`，靠 `max-height` 过渡实现同一元素的折叠/展开（easeOutExpo 先快后慢）。文本卡折叠 `max-height:2.9em`（两行）、展开 `max-height:220px` 且 `overflow-y:auto`，文字由 muted 变 text，短内容自适应、长内容在最大高度内滚动；图片卡折叠 `max-height:52px`（容器裁剪出长方形缩略图）、展开 `max-height:240px` 且可滚动，图片保持自然宽高比；颜色卡无 body、紧凑不展开（head 星标仅在颜色卡渲染，消除非颜色卡的隐藏冗余按钮）。手风琴 hover 自动展开与 pointer 驱动机制保留。**真机实测（临时长文本/长图条目，验证后已删除并恢复 507 条）**：截图启动后两个全屏 overlay 出现、置物架窗口保持不关闭，Esc 后 overlay 消失、置物架完整恢复；长文本与长图展开均在固定最大高度内出现滚动条，普通短文本/图片自适应无多余空白。50 测试通过，tsc/vite/fmt/clippy 干净，无调试残留 |
| G60 | ~~卡片展开防抖 + 复制飞向鼠标动效 + 架内复制不回录（#269）~~ **已完成（2026-12）** | P2 | 用户四项诉求：① 长卡片展开时下方卡片「回弹/跳一下」；② 鼠标停在卡片边缘（如右上角）时卡片在弹开/收起间反复横跳、整列抖动；③ 点击复制加「卡片飞向鼠标箭头」的精灵式动效（原卡片不动、只让克隆体收过去）；④ 置物架内复制的内容不要再回录，否则反复复制产生大量重复。**根因（诉求①）**：一次 focus 变化最多触发 3 次 `keepInView`（apply 立即基于旧高度一次 + focusId effect 的 rAF 一次 + 420ms 一次），基于不同中间高度反复改 `scrollTop`，加上 easeOutExpo 在内容实际高度远小于目标 max-height（220/240）时骤停，形成回弹。**根因（诉求②）**：`hitTest` 纯按卡片中心最近、无滞回无防抖，鼠标在两卡边界或卡片展开导致中心漂移时，相邻卡片中心交替成为最近，focusId 快速来回切换。**修复（ShelfWindow.tsx + shelf.css）**：`hitTest` 改为先做严格矩形命中（鼠标在某卡片 `[top,bottom]` 内即选它，卡片在正常流中不重叠），指针落在间隙时保持当前 focus（`focusIdRef` 粘性），仅当进入另一卡片矩形才切换，无当前 focus 时才回退中心最近；`keepInView` 收敛为动画结束后单次（360ms），不再中途反复改 scrollTop；body 过渡曲线由 easeOutExpo 0.38s 改为 easeOutQuint `cubic-bezier(0.22,1,0.36,1)` 0.34s，推动更平滑。**飞行动效（诉求③）**：点击时 `launchFly` 读取卡片 rect 与鼠标坐标，渲染一个 fixed、pointer-events:none 的 `s-fly` 克隆（同卡片视觉），双 rAF 后 `is-armed` 触发 transform 平移到指针并 scale(0.18)、淡出（0.48s），结束后移除；原卡片在正常流保持不动，与「✓ 已复制」pill 配合。**架内复制不回录（诉求④）**：clipboard_watch.rs 新增文本自我指纹队列 `SELF_TEXT_FPS` 与 `mark_self_text`/`take_self_text`（机制同 G56 图片队列，5 秒窗口、命中即消费），`copy_text_to_clipboard` 写入前标记，watch_loop 文本分支命中即跳过；图片路径经 `write_png_to_clipboard` 的 `mark_self_image` 已覆盖，确认无漏网。**真机实测**：静止时 focus 稳定不自行切换、移动时干净切换一次，动画中途截图确认长文本平滑展开、下方卡片自然推动无回弹；点击复制可见克隆飞向鼠标并出现「✓ 已复制」；文本/图片多次架内复制后条目数恒定（505）。50 测试通过，tsc/vite/fmt/clippy 干净，临时脚本与截图已清理 |

---

## 四、明确不做

- 屏幕录制与视频剪辑（赛道拥挤、实现重，偏离定位）
- 官方云图床与云同步（隐私与运维成本，坚持本地优先）
- 账号、会员、付费功能墙
- 移动端（资源聚焦桌面双平台）
- 插件平台/通用启动器（生态壁垒高，不做 uTools/Raycast 模式）
- 文件搜索（Spotlight / Everything / Raycast 已足够强）
- 系统清理/安全类（权限敏感、口碑风险、维护碎）
- F27 窗口置顶、F29 窗口分屏（依赖辅助功能权限、偏离屏幕效率工具箱定位，已确认不做）

---

## 五、维护规则

1. 新想法先加到"待议池"，确认要做再提为 P0 并补详情，不直接进开发。
2. 需求状态在实际开发/验证后更新，保持与代码一致；已完成项不删，作为能力清单留存。
3. 每个 P0 完成后同步更新本文件与 README 功能清单。
4. 范围判断标准：优先收"处理屏幕所见、图像、窗口、剪贴板"的工具；与此无关的进待议池，避免工具集失焦。
