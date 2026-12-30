#!/usr/bin/env node
// Build the static updater manifest (latest.json) from the built .sig files.
//
// The macOS build is a single universal bundle, so the same .app.tar.gz and its
// signature serve both darwin-aarch64 and darwin-x86_64. Windows maps to the
// NSIS .exe updater artifact.
//
// Usage:
//   node scripts/gen-latest-json.mjs \
//     --version 0.1.1 \
//     --notes path/to/release-notes.txt \
//     --mac-sig path/to/Transnap.app.tar.gz.sig --mac-url https://... \
//     --win-sig path/to/Transnap-setup.exe.sig --win-url https://... \
//     --out path/to/latest.json

import { readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
function getArg(name) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : null;
}

const version = getArg("version");
const notesFile = getArg("notes");
const macSigPath = getArg("mac-sig");
const macUrl = getArg("mac-url");
const winSigPath = getArg("win-sig");
const winUrl = getArg("win-url");
const out = getArg("out");

if (!version || !macSigPath || !macUrl || !winSigPath || !winUrl || !out) {
  console.error(
    "missing required arguments: --version, --mac-sig, --mac-url, --win-sig, --win-url, --out",
  );
  process.exit(1);
}

const macSignature = readFileSync(macSigPath, "utf8").trim();
const windowsSignature = readFileSync(winSigPath, "utf8").trim();

const manifest = {
  version,
  notes: notesFile ? readFileSync(notesFile, "utf8").trim() : "",
  pub_date: new Date().toISOString(),
  platforms: {
    "windows-x86_64": {
      signature: windowsSignature,
      url: winUrl,
    },
    // Same universal artifact + signature for both macOS architectures.
    "darwin-aarch64": {
      signature: macSignature,
      url: macUrl,
    },
    "darwin-x86_64": {
      signature: macSignature,
      url: macUrl,
    },
  },
};

writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`wrote ${out}`);
