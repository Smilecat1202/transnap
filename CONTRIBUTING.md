# Contributing to Transnap

Thanks for your interest in improving Transnap! This is a small, local-first project and contributions of all kinds are welcome — bug reports, feature ideas, documentation, and code.

## Before you start

- For a bug or a larger change, consider opening an [issue](https://github.com/Smilecat1202/transnap/issues) first so we can align on the approach.
- Read the [development overview](docs/development/README.md) for the architecture, window routing, and directory map.

## Prerequisites

- [Node.js](https://nodejs.org/) 22 and [pnpm](https://pnpm.io/) 12
- [Rust](https://www.rust-lang.org/tools/install) stable toolchain (via rustup)
- Tauri 2 system dependencies:
  - **macOS:** Xcode Command Line Tools (`xcode-select --install`)
  - **Windows:** Visual Studio C++ build tools and WebView2 (preinstalled on Windows 11)

## Setting up

```bash
pnpm install
pnpm tauri dev
```

The Tauri dev command starts the Vite dev server and the native app together. For frontend-only work you can also run `pnpm dev` and open it in a browser.

## Before submitting a pull request

Run the same checks as CI:

```bash
pnpm build                 # Type-check and build the frontend
cd src-tauri
cargo fmt --check          # Formatting
cargo clippy               # Lints
cargo test                 # Rust tests
```

Auto-fix formatting with `cargo fmt`. Keep changes focused and avoid mixing unrelated work in one PR.

## Commit and pull request process

1. Fork the repository and create a topic branch from `main`.
2. Make small, logical commits; write commit messages that describe the change and why.
3. Push your branch and open a pull request against `main`.
4. Fill in the PR description: what changed, how it was tested, and any related issue.
5. Make sure CI is green and address review feedback.

## Reporting issues

Use the built-in templates for [bug reports](.github/ISSUE_TEMPLATE/bug_report.md) and [feature requests](.github/ISSUE_TEMPLATE/feature_request.md). Include steps to reproduce, your OS and version, and screenshots or logs when relevant. Never paste API keys or other secrets.

## Security

If you discover a security vulnerability, do not open a public issue. See [SECURITY.md](SECURITY.md) for how to report it responsibly.

By contributing, you agree that your contributions will be licensed under the project's [MIT License](LICENSE).
