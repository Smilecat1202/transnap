# Security Policy

## Supported versions

Transnap is under active development. Security fixes are applied to the latest released version.

| Version | Supported |
| --- | --- |
| Latest release | Yes |
| Older releases | No |

## Reporting a vulnerability

Please do **not** open a public issue for security vulnerabilities. Instead, use GitHub's private vulnerability reporting:

1. Go to the repository's **Security** tab.
2. Click **Report a vulnerability**.
3. Describe the issue with as much detail as possible.

If private reporting is unavailable, you can also reach the maintainer through the in-app feedback channel.

### What to include

- A description of the vulnerability and its impact
- Steps to reproduce, with a proof of concept if possible
- Affected version and operating system
- Any suggested remediation

## Response process

- We will acknowledge your report and begin an initial assessment.
- We will keep you informed of progress and notify you when a fix is released.
- Please give us a reasonable window to investigate and fix before disclosing publicly.

## Security design notes

Transnap is built local-first:

- Core capture and OCR features run entirely on your device; only AI actions you explicitly trigger make network requests, and they send the minimum necessary text.
- API keys are stored in an encrypted local vault (AES-256-GCM), never in plaintext.
- Installer SHA-256 checksums are published on each release so downloads can be verified.
