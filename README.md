# Transnap

**Translate + Snap — press a hotkey, snip any region of your screen, and run AI actions on it: translate the text, explain what the image shows, extract text, or pin it to a screen-edge shelf. Built with Tauri and Rust. Open source under the MIT license.**

> Status: early development. v0.1 is not released yet.
> Docs (Chinese): [Project Plan](docs/PROJECT_PLAN.md) · [Product Requirements](docs/PRD.md) · [Competitive Analysis](docs/competitive-analysis.md) · [Post-capture Actions](docs/post-capture-actions.md) · [Clipboard & Shelf](docs/clipboard-shelf.md) · [Clipboard Research](docs/clipboard-research.md) · [UI Design Drafts](docs/design/README.md)

## Why Transnap

- **Instant workflow**: global hotkey → region select → OCR → AI translation, without leaving the current window
- **Privacy first**: screenshots and OCR stay on your machine by default; only the extracted text is sent to the AI endpoint you configure yourself
- **Offline OCR**: uses the native OS OCR engines (Vision on macOS, Windows.Media.Ocr on Windows) — free and offline
- **Bring your own model**: speaks the OpenAI-compatible API, so it works with OpenAI, compatible gateways, and local Ollama
- **Lightweight**: a small Tauri-based installer instead of a heavy Electron bundle

## Platforms

- macOS (Apple Silicon & Intel)
- Windows 10 / 11

Linux support is planned after v0.1.

## How it works

1. Press the global hotkey (configurable).
2. Drag to select a region on any screen.
3. Transnap runs OCR on the selection and sends the text to the configured AI endpoint.
4. A floating panel shows the original text and the translation, with one-click copy.

## Configuration

- Global shortcut
- AI endpoint URL and API key (stored in the OS keychain / credential manager)
- Source and target languages
- Launch at login

## Development

Prerequisites: Rust toolchain, Node.js, pnpm (or npm).

```bash
# scaffold will be added at M0
pnpm install
pnpm tauri dev
```

## Roadmap

- [ ] M0: scaffold, global shortcut, full-screen capture
- [ ] M1: region overlay + native OCR
- [ ] M2: OpenAI-compatible translation provider + result panel
- [ ] M3: tray, settings, secure key storage, installers
- [ ] M4: public v0.1 release with CI-built binaries

## License

[MIT](LICENSE)
