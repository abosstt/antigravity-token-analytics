# Token Analytics for Antigravity

[English](README.md) | [简体中文](README.zh-CN.md)

A zero-dependency Antigravity sidecar plugin & Antigravity IDE / VS Code `.vsix` sidebar extension (`Extensions -> Token Analytics`) for inspecting per-step token usage, USD/CNY API cost estimates, cache savings, TTFT, tok/s streaming speed, and project/session breakdowns across **Antigravity Desktop**, **Antigravity IDE**, and **Antigravity CLI (`agy`)**.

## Showcase

| Wide Dashboard & KPI Overview | Side-Pane Filter & Neon Dropdowns |
| :---: | :---: |
| ![Token Analytics Wide Dashboard](docs/images/analytics-overview.png) | ![Token Analytics Side Pane](docs/images/analytics-narrow.png) |

## Key Features

- **Read-Only Local SQLite Analytics (Desktop + CLI)**:
  - Scans Antigravity Desktop (`~/.gemini/antigravity/conversations/*.db`) and Antigravity CLI (`~/.gemini/antigravity-cli` / `agy*`) SQLite databases in strict `{ readOnly: true }` mode.
  - Reads `conversation_summaries.db` for official conversation titles, workspace URIs, and parent-subagent hierarchy.
- **Accurate Token & Model Attribution**:
  - **Global Fork / Swarm Deduplication**: Deduplicates steps by `requestId` / `botId` (preferring main sessions and earliest database birthtime) so forked sessions or Swarm workers never inflate totals.
  - **Proto3 Default Enum Recovery**: Restores step `genIdx = 0` models omitted by Proto3 wire defaults and resolves cross-DB model enum hints, TTFT, and stream tok/s metrics.
- **USD / CNY Pricing Engine & Online Price Sync**:
  - Built-in pricing table with `>200k` long-context tier toggle, currency switch (`$ USD` / `¥ CNY`), configurable FX rate, and cache savings estimation.
  - One-click sync from upstream LiteLLM public model pricing JSON (`GET/POST /api/pricing`, `POST /api/pricing/sync`), persisted safely in Antigravity's `sidecar_data`.
- **Frosted Glass UI & Visual Time-Range Picker**:
  - Beatframe-inspired cursor-tracking spotlight cards, luminous glass pill tabs, animated KPI counters, color-coded cache hit % badges, and collapsible Model / Project / Session breakdowns with lazy-loaded step cards.
  - Visual mini-calendar range picker + quick presets (`Today`, `Yesterday`, `7d`, `30d`, `All`) + instant keyword search, CSV export (with UTF-8 BOM & formula-injection defense), and wide-screen browser view.
- **Antigravity IDE / VS Code Sidebar Extension (`.vsix`, v0.3.2)**:
  - Native Activity Bar webview extension built from `ide-extension/` reusing the exact same `plugin/sidecars/analytics_pane` server via a zero-dependency `sidecar_sdk` loopback shim (`127.0.0.1` only).
  - Syncs live with IDE light/dark theme variables and persists UI preferences (`pricing`, tabs, currency) safely across IDE restarts.
- **Built-In Online Auto/Manual Updater (v0.3.0)**:
  - Silent 24h update check against GitHub Releases (`abosstt/antigravity-token-analytics`) with a subtle topbar notification dot.
  - Flexible user preferences: **Skip this version** (`不更新本次`) or **Disable auto-checks permanently** (`永久不更新 / 不再提示`) while still allowing manual checks & updates anytime or re-enabling auto-checks.
  - Zero-dependency ZIP hot-updater with HTTPS domain allowlist, Zip-Slip protection, automatic backup + rollback (keeping the latest 3 backups), and full preservation of your local `pricing.json`.

## Requirements

- **Antigravity** (Desktop, Antigravity IDE / VS Code, and/or `agy` CLI)
- **Node.js >= 22** (uses built-in `node:sqlite`, `node:zlib`, `node:test`, and native `fetch`; zero npm packages required)

## Installation

### Option 1: One-Line Remote Installer (Desktop + IDE, Recommended)

- **Windows (PowerShell)**:
  ```powershell
  # Auto-install Desktop plugin + Antigravity IDE extension (when Antigravity IDE is detected)
  irm https://raw.githubusercontent.com/abosstt/antigravity-token-analytics/main/install.ps1 | iex

  # Install IDE .vsix extension only (Antigravity IDE / VS Code / Cursor)
  $env:AGY_INSTALL_TARGET='ide'; irm https://raw.githubusercontent.com/abosstt/antigravity-token-analytics/main/install.ps1 | iex
  ```
- **macOS / Linux**:
  ```bash
  # Auto-install Desktop plugin + Antigravity IDE extension (when Antigravity IDE is detected)
  curl -fsSL https://raw.githubusercontent.com/abosstt/antigravity-token-analytics/main/install.sh | bash

  # Install IDE .vsix extension only
  curl -fsSL https://raw.githubusercontent.com/abosstt/antigravity-token-analytics/main/install.sh | AGY_INSTALL_TARGET=ide bash
  ```

Both commands automatically fetch the latest release: Desktop code goes to `~/.gemini/config/plugins/token-analytics` (preserving `sidecar_data`), while IDE mode installs `token-analytics-ide-*.vsix` (supporting both IDE CLI and direct `~/.antigravity-ide/extensions` registration).

### Option 2: Antigravity IDE Direct `.vsix` Download

Download `token-analytics-ide-<version>.vsix` directly from [GitHub Releases](https://github.com/abosstt/antigravity-token-analytics/releases/latest), then in Antigravity IDE / VS Code open **Extensions -> `...` -> Install from VSIX...** and select the downloaded `.vsix` file.

### Option 3: Local Repository Scripts

- **Windows**:
  Download or clone this repository and double-click `install-windows.bat`, or run `./install.ps1 -Target auto|app|ide|all`.
- **macOS / Linux**:
  ```bash
  chmod +x install.sh
  ./install.sh --target auto # or app / ide / all
  ```

### Option 4: Manual Desktop Plugin Install

Copy the `plugin/` directory to your Antigravity plugins folder and rename/place it as `token-analytics`:
- Windows: `%USERPROFILE%\.gemini\config\plugins\token-analytics`
- macOS / Linux: `~/.gemini/config/plugins/token-analytics`

Then restart Antigravity (or toggle **Token Analytics** off and back on in **Plugins Manager**).

## Security & Privacy

- **100% Local & Read-Only DB Access**: Conversation SQLite databases are opened exclusively with `{ readOnly: true }`. No telemetry or conversation data leaves your machine.
- **Hardened Local Browser Launch**: `/api/open-browser` validates both `127.0.0.1:<port>` origin and the running sidecar's unique `SERVER_BOOT` token before launching the system browser.
- **Hardened Self-Updater**: Only accepts HTTPS URLs from `github.com/abosstt/antigravity-token-analytics/*`, `codeload.github.com/abosstt/antigravity-token-analytics/*`, `objects.githubusercontent.com`, and `release-assets.githubusercontent.com` (re-validating redirects), rejects Zip-Slip paths, enforces size limits, and auto-restores backups on write errors.

## License

[MIT](LICENSE)
