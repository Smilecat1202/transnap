# 发版流程

> 记录 Transnap 从改版本号到产出安装包的标准步骤。项目尚未公开发布，当前版本 `0.1.0`。

## 版本号规则

- 采用语义化版本：`主版本.次版本.修订号`（`MAJOR.MINOR.PATCH`）。
- 0.x 阶段：API 与功能仍可能调整，新增功能提升次版本，修复提升修订号。
- 打 tag 时带 `v` 前缀，如 `v0.1.0`。

## 发版前检查

发版前在本地完整跑一遍回归，全部通过才继续：

```bash
pnpm build
cd src-tauri
cargo fmt
cargo clippy
cargo test -- --skip keyring_roundtrip_and_delete
```

- 确认本次改动对应的文档、`BACKLOG.md` 状态已同步，无遗留临时调试代码。
- 确认 CHANGELOG 已写好本次版本条目。

## 发版步骤

1. 统一三处版本号，保持一致：
   - `package.json` 的 `version`
   - `src-tauri/tauri.conf.json` 的 `version`
   - `src-tauri/Cargo.toml` 的 `version`
2. 在根目录 `CHANGELOG.md` 把本次改动从 `Unreleased` 归入新版本号。
3. 提交以上改动。
4. 打 tag 并推送：

```bash
git tag v0.1.0
git push origin main --tags
```

## 自动构建与发布

- 推送 `v*` tag 触发 `.github/workflows/release.yml`，在三个目标上构建：
  - macOS Apple Silicon（aarch64）
  - macOS Intel（x86_64）
  - Windows
- tauri-action 自动把安装包上传到 GitHub Release，并生成一个**草稿（draft）**版本，非预发布。
- 日常推送到 `main` 或 PR 会触发 `ci.yml`（macOS/Windows 双端构建、测试、格式检查），用于持续回归。

## 发布后

- 检查草稿 Release 的产物是否齐全、安装包可正常安装。
- 补全 Release Notes（可参考 CHANGELOG 本次条目），确认无误后从草稿发布。
- 分发渠道（GitHub 之外的国内访问方式）暂未确定，后续再补充，不在此展开。
