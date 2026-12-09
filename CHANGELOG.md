# Changelog

All notable changes to **Token Analytics** are documented in this file.

## v0.3.2 (2026-12-09)

- **Antigravity IDE / VS Code Sidebar Extension (`.vsix`)**:
  - Added `ide-extension/` (`antigravity-token-analytics-ide`) with a zero-dependency `sidecar_sdk` loopback HTTP shim (`sidecar-sdk-shim.mjs`) reusing `plugin/sidecars/analytics_pane` directly.
  - Added live IDE light/dark CSS variable synchronization, persistent IDE UI preferences across restarts (`ide-ui-prefs.json`), external link forwarding, and a pure-Node `.vsix` packager (`ide-extension/build-vsix.mjs`).
- **One-Click IDE Installation & Fallback**:
  - Upgraded `install.ps1` (`-Target auto|app|ide|all`, `AGY_INSTALL_TARGET`) and `install.sh` (`--target`) to auto-discover Antigravity IDE from User/Machine `PATH` and Windows uninstall registry entries, deduplicate `.cmd` wrappers, and fall back to direct `~/.antigravity-ide/extensions` registration if CLI invocation fails.
  - Updated GitHub Actions CI & Release workflow to build and attach `token-analytics-ide-*.vsix` alongside the Desktop `.zip` archive.

## v0.3.1 (2026-12-08)

- **Sticky Frosted Topbar & Filter Chrome**: Pinned the header, time presets, and filter controls on scroll (`position: sticky`) across both narrow side-pane and wide browser views.
- **Dropdown Style 3 (Neon Gradient Ring + Sliding Track)**: Replaced native `<select>` dropdowns (`Model`, `Thinking Level`, `Workspace`, detail project/session/sort/page-size) with frosted glass popovers, glowing gradient rings, and spring-animated hover tracks.
- **Prominent Reset Button**: Highlighted `#btn-reset` with a warm amber-coral capsule, auto-glow when any filter is non-default, and click spin animation.
- **1-Line Remote Installers**: Added `install.ps1` (`irm ... | iex`) and upgraded `install.sh` (`curl ... | bash`) so users can install without manually cloning the repository.

## v0.3.0 (2026-12-08)

- **Built-in Online Auto/Manual Updater (`updater.mjs`)**:
  - Added 24h silent GitHub Releases update check (`abosstt/antigravity-token-analytics`) with `raw.githubusercontent.com` / `jsDelivr` fallback and topbar notification dot.
  - Added user update preferences: **Skip this version** (`不更新本次`) and **Disable auto-check permanently** (`永久不更新（不再提示）`) with full support for manual check/update or re-enabling anytime.
  - Added pure Node zero-dependency ZIP extractor with HTTPS allowlist, redirect validation, Zip-Slip path sanitization, and size caps (10 MiB ZIP / 20 MiB extracted).
  - Added automatic pre-update backup (retaining latest 3 backups in `sidecar_data`) with auto-restore on copy errors and one-click rollback (`POST /api/update/rollback`), never overwriting `pricing.json`.
- **Open-Source Release Preparation**:
  - Added MIT `LICENSE`, bilingual `README.md` / `README.zh-CN.md`, `install-windows.bat`, `install.sh`, and `.github/workflows/release.yml` CI + Release packaging workflow.
  - Added cross-platform `/api/open-browser` fallback (`powershell.exe` / `open` / `xdg-open`).

## v0.2.4 (2026-12-08)

- Updated LiteLLM online pricing sync matchers (`gemini/gemini-4-neon`, `gemini/gemini-4-carbon`, `gemini/gemini-4-hydrogen`, `claude-opus-5-5`, `claude-sonnet-5-5`, `fireworks_ai/gpt-oss-120b`) and 179-model fallback catalog lookup.
- Fixed stale `pricing.json` cache invalidation via `statSig()` and cleared outdated `>200k` tier pricing when upstream models are flat-priced.

## v0.2.3 (2026-12-08)

- Added `POST /api/pricing/sync` to fetch public API rates from LiteLLM (`pricing.mjs`) and moved the Desktop/CLI source filter ahead of the index badge.

## v0.2.0 (2026-12-08)

- Added USD/CNY pricing engine, interactive visual calendar range picker, Scheme A hero dual KPIs, Beatframe frosted glass spotlight & Style 1 luminous glass pill controls, Antigravity CLI (`agy`) support, Proto3 `genIdx = 0` recovery, and global `requestId` / `botId` deduplication.

## v0.1.0 (2026-12-07)

- Initial release with Antigravity sidecar panel, SQLite step scanning, and CSV export.
