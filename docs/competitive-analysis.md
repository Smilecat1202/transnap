# Transnap 竞品调研报告

> 调研日期：2026-12-11
> 范围：macOS 与 Windows 主流截图工具、开源截图工具、截图翻译类工具

## 1. 竞品全景

按产品形态分为四类：

| 分类 | 代表产品 |
| --- | --- |
| 独立截图工具（跨平台） | Snipaste、Lightshot |
| 平台全能型（以 Mac 为主） | CleanShot X、Shottr、iShot、Xnip |
| 开源 / 系统自带（Windows 为主） | ShareX、Greenshot、Windows 截图工具、macOS 自带截图 |
| 截图翻译 / OCR 方向 | Bob、Easydict、有道翻译桌面版、Screen Translator |
| 应用附带能力 | 微信截图、飞书截图 |

## 2. 重点竞品详析

### 2.1 Snipaste（Win / Mac / Linux）

- 价格：个人使用永久免费；2.0 起商用需授权，单设备 45 元 / $8.99，3 设备 99 元
- 核心功能：区域截图、截图贴图（钉屏）、丰富标注、像素级取色、剪贴板内容转浮窗；安装包仅约 4MB，无运行时依赖
- 优点：
  - 截图 + 贴图的核心体验打磨到极致，启动快、交互直觉
  - 个人免费且无功能次数限制，便携版可直接运行
  - 多显示器、高分屏支持好
- 缺点：
  - 无 OCR、无翻译、无录屏、无滚动长截图
  - 付费差异主要在商用授权，个人用户升级动力弱
  - Mac 版推出较晚，界面风格偏 Windows 习惯

#### 2.1.1 Snipaste 2.9 实测拆解（macOS，2026-12-12）

- 技术栈：Qt 框架（"Built with Qt"），非原生、非 Electron。Snipper 截图窗平时 1×1 隐藏、触发后放大全屏（window layer 102），Paster 贴图窗 layer 25，放大镜为独立小窗 layer 103，工具条在 Snipper 内自绘
- 窗口检测：「自动检测窗口」（默认开）与「自动检测界面元素」（默认关）是两个独立开关，Tab 切换；命中鼠标下 **z-order 最顶层**窗口并高亮其完整边界（即使大部分被遮挡）；样式为 2px 蓝框 + 8 锚点 + 左上尺寸气泡 + 全屏十字线
- 一级工具条（单条扁平）：形状（矩形+椭圆）、箭头、铅笔、马克笔、马赛克、文字、**橡皮擦** ｜ 撤销/重做 ｜ 关闭/贴图/保存/复制
- 二级参数（工具条下方左对齐）：20 预设色 + 自定义；文字含加粗/斜体/描边/字体/字号；马赛克含圆/方笔触、高斯模糊、块大小滑块
- 确认动作可配置：双击/回车 = 复制并退出，中键 = 贴屏并退出
- 免费版边界：序号标注、界面元素级标注、二次编辑、OCR 为专业版独有

### 2.2 CleanShot X（Mac 独占）

- 价格：$29–35 买断（含一年更新），也可通过 Setapp 订阅使用；闭源
- 核心功能：区域/窗口/全屏截图、滚动长截图、端侧 OCR（30+ 语言）、屏幕录制、GIF、云分享链接、贴图、截图历史、背景模板、全套标注与打码
- 优点：Mac 端功能最全的"全家桶"，标注编辑器体验第一梯队，录屏剪辑一体化
- 缺点：价格高、仅支持 Mac、安装包约 45MB、无像素标尺类工具，对只需要简单截图的用户过重

### 2.3 Shottr（Mac 独占）

- 价格：个人免费，商用 $12 一次性买断；闭源，个人开发者维护
- 核心功能：安装包仅 2–3MB，滚动截图、端侧 OCR、像素标尺、屏幕测距、取色器、贴图、基础标注
- 优点：极致轻量、响应快，像素级测量工具是设计师刚需，免费版诚意足
- 缺点：无录屏、无云服务（仅支持自带 S3）、标注能力朴素、单人维护存在可持续性风险

### 2.4 iShot / Xnip（Mac，国产）

- iShot：免费 + 内购。截图、录屏、长截图、GIF、OCR、标注一体，免费功能多；缺点是界面复杂、部分交互不直观
- Xnip：免费 + 订阅，App Store 上架十年。以滚动长截图起家，100% 离线运行（无网络权限），支持带窗口阴影的多窗口截图、OCR、贴图；缺点是免费版滚动截图含水印，专业版为订阅制
- 共同问题：长截图靠多帧拼接，遇到纯色区域或非纯色背景时拼接失败率较高，行业普遍未完美解决

### 2.5 ShareX（Windows 独占，开源 GPL）

- 价格：完全免费开源，持续开发 18 年，全球下载超 3400 万次
- 核心功能：10+ 种捕获方式、滚动截图、屏幕录制、GIF、OCR、取色、80+ 上传目标、捕获后自动化任务、快捷键完全可定制
- 优点：功能天花板，工作流可编排，开源可审计，是 Windows  power user 的默认选择
- 缺点：界面复杂、学习曲线陡，对普通用户严重过剩；仅支持 Windows；录屏能力基础

### 2.6 Greenshot（Windows，开源 GPL）

- 价格：免费开源，安装包仅 3.8MB
- 核心功能：区域/窗口/全屏截图、好用的标注编辑器、一键导出 Office、邮件、Jira、Imgur
- 优点：轻量简单、几分钟上手、资源占用极低，适合 Win7 到老版本系统
- 缺点：无滚动截图、无录屏、界面老旧，Mac 版已弃坑

### 2.7 Lightshot（Win / Mac，免费闭源）

- 价格：免费，约 2.7MB
- 核心功能：极简区域截图、基础标注、一键上传 prnt.sc 取短链、以图搜图
- 优点：两次点击完成截图，新手零门槛
- 缺点：功能单一，无 OCR/录屏/滚动截图；上传图床公开可枚举，隐私争议大；近年空白截图等 bug 频发

### 2.8 系统自带工具

- **macOS 截图**：Shift+Command-3/4/5，支持区域、窗口、全屏、录屏和缩略图快编。免费、稳定、无需安装。短板：标注基础、无贴图、无翻译、流程内无 OCR 入口
  - 重要澄清：**macOS 自带截图快捷键是可以自定义的**，路径为「系统设置 → 键盘 → 键盘快捷键 → 截屏」，只是入口较深，普通用户很难发现
- **Windows 截图工具**：Win+Shift+S 唤起，支持区域/窗口/全屏、录屏；2025 年起内置本地 OCR（"文本操作"）和敏感信息快速打码。短板：标注简单、无贴图、无翻译、自动化能力弱

### 2.9 Bob / Easydict（Mac，开源）

- Bob：MIT 开源，定位翻译与 OCR 工具，支持划词、截图、输入三种翻译模式，接入 30+ 翻译服务，插件体系开放
- Easydict：开源词典翻译应用，系统 OCR 截图翻译、静默 OCR、多服务结果同屏对比、TTS 朗读、支持 mdict 词典
- 优点：免费开源、截图翻译流程成熟、OCR 可离线、服务可插拔
- 缺点：二者均为 Mac 独占；定位是翻译/词典而非截图工具，不做截图保存、标注、贴图等完整截图体验

### 2.10 有道翻译桌面版 / Screen Translator

- 有道翻译桌面版：闭源商业软件，截图翻译、划词翻译、离线语言包、109 语种、文档翻译，功能重、账号体系完整
- Screen Translator：开源项目，全屏/选区翻译、像素级原位覆盖（译文直接贴在原文位置，视觉接近原生汉化）、支持 Google/OpenAI/Anthropic/DeepL/Ollama，快捷键全自定义，是与 Transnap 形态最接近的参照物
- 启示：**原位覆盖式翻译**是游戏、外文软件场景下的高价值交互，值得列入后续路线

### 2.11 微信 / 飞书截图

- 能力：区域截图、标注、钉屏，新版已支持 OCR 提取文字，飞书还支持翻译
- 优点：免费、多数人已安装、标注够用
- 缺点：必须先启动并登录对应应用，本质是 IM 的附属功能，无法独立常驻，违背"即用即走"

## 3. 横向对比总表

| 产品 | 平台 | 开源 | 价格 | OCR | AI 翻译 | 贴图 | 标注 | 录屏 | 长截图 | 快捷键自定义 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Snipaste | Win/Mac/Linux | 否 | 个人免费 | 否 | 否 | 是 | 是 | 否 | 否 | 部分 |
| CleanShot X | Mac | 否 | $29 起 | 是 | 否 | 是 | 强 | 是 | 是 | 部分 |
| Shottr | Mac | 否 | 免费/$12 | 是 | 否 | 是 | 基础 | 否 | 是 | 部分 |
| iShot | Mac | 否 | 免费+内购 | 是 | 否 | 是 | 是 | 是 | 是 | 部分 |
| Xnip | Mac | 否 | 免费+订阅 | 是 | 否 | 是 | 是 | 否 | 是 | 部分 |
| ShareX | Win | 是 (GPL) | 免费 | 是 | 否 | 是 | 中 | 是 | 是 | 是 |
| Greenshot | Win | 是 (GPL) | 免费 | 插件 | 否 | 否 | 是 | 否 | 否 | 是 |
| Lightshot | Win/Mac | 否 | 免费 | 否 | 否 | 否 | 基础 | 否 | 否 | 是 |
| Bob | Mac | 是 (MIT) | 免费 | 是 | 是 | 否 | 否 | 否 | 否 | 是 |
| Easydict | Mac | 是 (MIT) | 免费 | 是 | 是 | 否 | 否 | 否 | 否 | 是 |
| Screen Translator | 跨平台 | 是 | 免费 | 是 | 是 | 否 | 否 | 否 | 否 | 是 |
| 微信/飞书 | Win/Mac | 否 | 免费 | 是 | 部分 | 是 | 是 | 否 | 否 | 否 |
| **Transnap（规划）** | **Win/Mac** | **是 (MIT)** | **免费** | **是（本地）** | **是** | **规划中** | **规划中** | **否** | **后续** | **是** |

## 4. 关键结论与市场机会

1. **"跨平台 + 开源 + 截图翻译"存在明确空位**。开源阵营被平台割裂：ShareX/Greenshot 仅 Windows，Bob/Easydict 仅 Mac；没有一个产品同时覆盖两端并把 AI 翻译作为一等公民
2. **截图工具与翻译工具互相不越界**。截图派（Snipaste、CleanShot）不做翻译；翻译派（Bob、Easydict）不做截图保存、标注、贴图。两者的结合点无人占据
3. **用户痛点真实且普遍**：系统自带工具入口深、自定义能力藏得深；IM 截图必须依附应用；商业软件要么付费要么闭源
4. **隐私是差异化武器**。Lightshot 图床、商业软件账号体系都有隐私顾虑；本地 OCR + 用户自带 Key（BYOK）+ 无账号无遥测的路线，在开发者群体中天然受信任
5. **可借鉴的最佳实践**：Snipaste 的贴图与轻量、Shottr 的像素工具、ShareX 的快捷键全开放、Screen Translator 的原位覆盖翻译、Bob/Easydict 的多服务插件化
6. **需要规避的坑**：滚动长截图拼接算法不成熟，不进 MVP；录屏赛道竞争激烈且实现重，不做；GPL 类依赖与 MIT 协议不兼容，技术选型时排除

## 5. 参考来源

- Snipaste 官网与免费/专业版对比：https://www.snipaste.com/ 、https://snipaste.ijinshan.com/pages/download/free-vs-pro.html
- CleanShot X 与 Shottr 对比：https://snapix.app/alternatives/cleanshot-x-vs-shottr/ 、https://capturo.pro/blog/cleanshot-x-vs-shottr
- Xnip 官网与 App Store 介绍：https://xnipapp.com/zh/
- ShareX 官网：https://getsharex.com/ ；ShareX vs Greenshot：https://zumie.io/vs/sharex-vs-greenshot
- Windows 截图工具文本操作：https://support.microsoft.com/zh-cn/windows/apps/use-snipping-tool-to-capture-screenshots
- macOS 截图快捷键自定义（Apple 官方支持）：https://support.apple.com/zh-cn/guide/mac-help/mh26782/mac
- Bob 官网：https://bobtranslate.com/ ；Easydict：https://www.easydict.app/
- Screen Translator：https://archer-sq.github.io/screen-translator/
- Lightshot：https://app.prntscr.com/zh-cn/
