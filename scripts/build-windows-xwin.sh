#!/usr/bin/env bash
# =============================================================================
# Transnap · Windows x64 NSIS 交叉编译（macOS 经 cargo-xwin，无需 Windows 机器）
#
# 前置（本机已就绪）：
#   rustup target add x86_64-pc-windows-msvc
#   cargo install cargo-xwin          # 首次下载 MSVC CRT/SDK 到 ~/Library/Caches/cargo-xwin
#   brew install makensis llvm
#
# 用法：
#   bash scripts/build-windows-xwin.sh
# =============================================================================
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
TRIPLE="x86_64-pc-windows-msvc"

# Homebrew(Apple Silicon) + LLVM 进 PATH：makensis / lld-link / clang-cl
export PATH="/opt/homebrew/bin:/opt/homebrew/opt/llvm/bin:$HOME/.cargo/bin:$PATH"
command -v cargo-xwin >/dev/null || { echo "[失败] 未找到 cargo-xwin，请 cargo install cargo-xwin" >&2; exit 1; }
command -v makensis >/dev/null || { echo "[失败] 未找到 makensis，请 brew install makensis" >&2; exit 1; }

echo "──────── ① 构建前端（production dist）────────"
pnpm build

echo "──────── ② 载入 cargo-xwin 交叉环境（MSVC CRT/SDK、lld-link、clang-cl）────────"
eval "$(cargo xwin env --target "$TRIPLE")"
# 打包阶段不需要 runner（无 wine），避免 tauri 误调用
unset "CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_RUNNER" || true

echo "──────── ③ tauri 交叉编译 + NSIS（release，custom-protocol）────────"
# 复用步骤①已构建的 dist，置空 beforeBuildCommand 避免重复构建；平台配置 tauri.windows.conf.json 自动合并
npx tauri build --target "$TRIPLE" --bundles nsis --features custom-protocol \
  --config "{\"build\":{\"beforeBuildCommand\":\"\"}}"

echo "──────── ④ NSIS 产物 ────────"
ls -la "src-tauri/target/$TRIPLE/release/bundle/nsis/"
echo "──────── Windows 交叉构建完成 ────────"
