# Transnap

[![CI](https://github.com/Smilecat1202/transnap/actions/workflows/ci.yml/badge.svg)](https://github.com/Smilecat1202/transnap/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-3b6cf6.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/Smilecat1202/transnap?color=3b6cf6)](https://github.com/Smilecat1202/transnap/releases/latest)
[![Platform: macOS | Windows](https://img.shields.io/badge/platform-macOS%20%7C%20Windows-555.svg)](#installing)

**English** · [简体中文](README.zh-CN.md)

**Translate + Snap — press a hotkey, snip any region of your screen, and run AI actions on it: translate the text in a side-by-side panel, ask what the image means, annotate it, pin it on top, or drop it onto a screen-edge shelf. Built with Tauri 2 and Rust. Open source under the MIT license.**

> Status: v0.1.0 is released for macOS and Windows.
>
> Docs: [Documentation index](docs/README.md) · [Development overview](docs/development/README.md) · [Release process](docs/development/release.md) · [Changelog](CHANGELOG.md) · [UI Design Drafts](docs/design/README.md)

## See it in action

Three features do most of the daily work.

**Snip and translate**

Press the global hotkey and drag over any region — a paragraph, an error message, part of a document. Native OCR reads the text and hands it to AI; the original and translation sit side by side, ready to copy.

<img src="assets/gifs/gif-translate.gif" width="720" alt="Hotkey capture, native OCR and AI translation in one flow">

<p><em>Snip → OCR → translate, all in one panel.</em></p>

**Pin on top**

A capture can become a floating window that stays above everything else. Zoom, rotate, change its opacity, or drag it anywhere.

<img src="assets/gifs/gif-pin.gif" width="720" alt="Pin a capture and drag the always-on-top window">

<p><em>The window stays on top and can be dragged or zoomed.</em></p>

**Screen-edge shelf**

Screenshots, colour picks and copied clips are automatically filed as cards. Hover at the screen edge and the shelf slides out — scroll to find anything, click to copy, star the ones you use often.

<img src="assets/gifs/gif-shelf.gif" width="720" alt="The shelf slides out and scrolls through cards">

<p><em>Everything stacks as cards, one edge-hover away.</em></p>

## Why Transnap

- **Instant workflow**: global hotkey → region select → OCR → AI, without leaving the current window
- **Fast translation**: native OCR followed by AI translation, with the original text and translation shown side by side in a result panel
- **Privacy first**: screenshots and OCR stay on your machine; only the extracted text is sent to the AI endpoint you configure
- **Offline OCR**: the native Vision engine on macOS — free, no in-app model to download
- **Bring your own model**: speaks the OpenAI-compatible API, so it works with OpenAI, compatible gateways, and local Ollama
- **Lightweight**: a small Tauri bundle instead of a heavy Electron app

## Features

- Configurable global hotkey to capture any region, with live size readout and Esc to cancel; press E to switch between rectangle and ellipse regions (the area outside an ellipse is transparent)
- Multi-monitor support with one independent overlay per screen; the whole screen dims and freezes on entry
- Snipaste-style automatic window detection: the window under the cursor is selected until you drag a free region (Tab to toggle)
- Pixel magnifier at the cursor, colour picker and distance ruler, with keyboard nudging and eight-way selection handles
- Native OCR for Chinese and English, with per-word bounding boxes
- AI translation with a processing indicator and real progress; results shown in a side-by-side panel with copy and target-language switching
- Screen pin: keep a capture always on top, with zoom, rotation, flip, opacity, click-through and drag; pins persist across restarts, can be saved to files, and shown or hidden all at once
- Turn clipboard text or images directly into a pin without taking a new screenshot first
- In-place annotation: rectangle, ellipse, arrow, pencil, highlight, mosaic, number badges and text, with undo/redo and a colour palette
- AI explain & follow-up: multimodal explanation of the whole screenshot, streamed, with multi-turn chat
- Screen-edge shelf: captures and clips stack as cards, click to copy, double-click to remove, star to keep
- Optional Boyenote integration: when the Boyenote note app is installed and paired, send a capture to it directly from the capture toolbar; the entry stays hidden until a compatible app is detected
- Clipboard history (off by default): watch text and images, with a built-in ignore list for password apps
- History search across text and image OCR, filtered by type
- Plain-text paste (⌘⌥V / Ctrl+Alt+V): strip rich formatting and paste clean text in one keystroke, with a toggle and custom shortcut
- Standalone toolbox window that opens on an overview page: every global shortcut, in-screenshot key and tool in one place, with click-through cards to jump into each tool
- Seven offline tools inside the toolbox:
  - QR codes: generate from any text/link, copy or save; decode QR images and open links
  - Image batch processing: convert PNG/JPG/WebP, tune JPG quality and resize (percent or longest edge), originals untouched
  - Text extraction: run native OCR on any image and copy the editable text, no translation needed
  - Developer text tools: format/minify JSON, Base64 and URL encode-decode (UTF-8 safe), case/naming conversions and Simplified-Traditional Chinese, all in the frontend
  - Security tools: CSPRNG-backed password generator with length/charset controls and an entropy meter, plus streaming file hashes (MD5/SHA-1/SHA-256/SHA-512) to verify downloads
  - Caffeine: keep the system or display awake during presentations and long tasks, with a timed auto-release
  - Batch rename: find-and-replace (text or regex), case and sequence rules with a conflict-checked preview and a two-phase commit that never overwrites files
- System tray with resident mode and optional launch at login

## Platforms

- macOS (Apple Silicon & Intel) — fully supported; a universal DMG covers both chips in one file
- Windows (64-bit) — supported with an NSIS installer that elevates via UAC
- Linux — planned for a later release

## Installing

Download the installer for your platform from [GitHub Releases](https://github.com/Smilecat1202/transnap/releases/latest):

| Platform | File | Download |
|---|---|---|
| macOS (universal, Apple Silicon + Intel) | `Transnap_0.1.0_universal.dmg` | [Download](https://github.com/Smilecat1202/transnap/releases/download/v0.1.0/Transnap_0.1.0_universal.dmg) |
| Windows (64-bit) | `Transnap_0.1.0_x64-setup.exe` | [Download](https://github.com/Smilecat1202/transnap/releases/download/v0.1.0/Transnap_0.1.0_x64-setup.exe) |

### Download mirrors (faster in mainland China)

If the GitHub download is slow or times out, use one of these mirrors. They serve the same files — verify them with the SHA-256 checksums below.

**gh-proxy.com**

- [macOS DMG](https://gh-proxy.com/https://github.com/Smilecat1202/transnap/releases/download/v0.1.0/Transnap_0.1.0_universal.dmg)
- [Windows EXE](https://gh-proxy.com/https://github.com/Smilecat1202/transnap/releases/download/v0.1.0/Transnap_0.1.0_x64-setup.exe)

**ghproxy.net**

- [macOS DMG](https://ghproxy.net/https://github.com/Smilecat1202/transnap/releases/download/v0.1.0/Transnap_0.1.0_universal.dmg)
- [Windows EXE](https://ghproxy.net/https://github.com/Smilecat1202/transnap/releases/download/v0.1.0/Transnap_0.1.0_x64-setup.exe)

**Lanzou Pan** (folder, no login needed to download; password: `4ool`)

- [Open the transnap folder](https://wwash.lanzouw.com/b01jtrqa1a)

**Windows:** double-click the installer and approve the UAC prompt to install for all users.

**macOS:** open the DMG and drag Transnap into Applications. The first releases are not signed or notarized, so Gatekeeper may block the app on first launch. To open it, right-click the app, choose **Open**, and confirm; or go to **System Settings → Privacy & Security** and click **Open Anyway**. The screen-capture feature additionally needs Screen Recording permission, granted in the same privacy settings.

### Verify the download

SHA-256 checksums for v0.1.0:

- `Transnap_0.1.0_universal.dmg`
  `1e62794842452120ba691e12e0bde7a3b37fcec551bbcb2110ce7f9520b78f92`
- `Transnap_0.1.0_x64-setup.exe`
  `e100fbd475b00c94416f0cbaa57432888051cb5adf2acf768c03e479ea5ad186`

You can also compute the SHA-256 of a downloaded file with the Security tool inside Transnap's own toolbox.

## Permissions

- **macOS**: Screen Recording permission is required to capture the screen; grant it in System Settings → Privacy & Security when first prompted.
- The API key is stored in an encrypted local vault (AES-256-GCM, file permission 0600), never in plain settings.

## Development

Prerequisites: a stable Rust toolchain, Node.js and pnpm.

```bash
pnpm install
pnpm tauri dev
```

Other useful commands:

```bash
pnpm build            # type-check and build the frontend
cd src-tauri
cargo test            # run Rust tests
cargo fmt             # format Rust code
```

## Roadmap

- [x] M0: scaffold, global shortcut, full-screen capture
- [x] M1: region overlay + native OCR on macOS
- [x] M2: OpenAI-compatible translation with a side-by-side result panel
- [x] M3: settings, secure key storage, tray, pin, annotation, shelf, clipboard history, AI explain
- [x] CI on macOS, release workflow and issue templates
- [x] M4: the first public GitHub release v0.1.0, shipping on macOS and Windows
- [x] M5: verified Windows support
- [ ] Later: signed and notarized macOS installers

## License

[MIT](LICENSE)
