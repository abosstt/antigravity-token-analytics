#!/usr/bin/env bash
# Purpose: Install or update Token Analytics (token-analytics v0.3.0) into the current user's Antigravity plugin directory.
# Target:  ~/.gemini/config/plugins/token-analytics
# Safety:  Idempotent replacement of plugin code only; preserves ~/.gemini/antigravity/sidecar_data/token-analytics (pricing.json, update-state.json, backups) and other plugins. Requires Node.js >= 22.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC_DIR="${SCRIPT_DIR}/plugin"
PLUGINS_ROOT="${HOME}/.gemini/config/plugins"
TARGET_DIR="${PLUGINS_ROOT}/token-analytics"

echo "[Token Analytics] Installing from: ${SRC_DIR}"
echo "[Token Analytics] Target path:     ${TARGET_DIR}"

if [[ ! -f "${SRC_DIR}/plugin.json" ]]; then
  echo "[Error] Missing ${SRC_DIR}/plugin.json. Please run this script from the repository/release root." >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "[Error] Node.js not found. Please install Node.js >= 22 first." >&2
  exit 1
fi

NODE_MAJOR="$(node -e "console.log(process.versions.node.split('.')[0])")"
if (( NODE_MAJOR < 22 )); then
  echo "[Error] Node.js v${NODE_MAJOR} detected, but Node.js >= 22 is required (for built-in node:sqlite)." >&2
  exit 1
fi

mkdir -p "${PLUGINS_ROOT}"
rm -rf "${TARGET_DIR}"
mkdir -p "${TARGET_DIR}"
cp -R "${SRC_DIR}/." "${TARGET_DIR}/"

echo "[Success] Token Analytics installed to ${TARGET_DIR}"
echo "Next step: Restart Antigravity or toggle Token Analytics off and back on in Plugins Manager."
