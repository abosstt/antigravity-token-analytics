#!/usr/bin/env bash
# Purpose: Install or update Token Analytics (token-analytics) in the current user's Antigravity plugins directory.
# Usage:   curl -fsSL https://raw.githubusercontent.com/abosstt/antigravity-token-analytics/main/install.sh | bash
#          or run locally from a cloned repository folder.
# Target:  ~/.gemini/config/plugins/token-analytics
# Safety:  No sudo required. Replaces plugin code idempotently while preserving ~/.gemini/antigravity/sidecar_data/token-analytics (pricing.json, update-state.json, backups). Requires Node.js >= 22.

set -euo pipefail

REPO="abosstt/antigravity-token-analytics"
PLUGINS_ROOT="${HOME}/.gemini/config/plugins"
TARGET_DIR="${PLUGINS_ROOT}/token-analytics"

if ! command -v node >/dev/null 2>&1; then
  echo "[Error] Node.js not found. Please install Node.js >= 22 first." >&2
  exit 1
fi

NODE_MAJOR="$(node -e "console.log(process.versions.node.split('.')[0])")"
if (( NODE_MAJOR < 22 )); then
  echo "[Error] Node.js v${NODE_MAJOR} detected, but Node.js >= 22 is required (for built-in node:sqlite)." >&2
  exit 1
fi

LOCAL_PLUGIN_DIR=""
if [[ -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]}" ]]; then
  CAND="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/plugin"
  if [[ -f "${CAND}/plugin.json" ]]; then
    LOCAL_PLUGIN_DIR="${CAND}"
  fi
fi

TEMP_DIR=""
cleanup() {
  if [[ -n "${TEMP_DIR}" && -d "${TEMP_DIR}" ]]; then
    rm -rf "${TEMP_DIR}"
  fi
}
trap cleanup EXIT

SRC_DIR="${LOCAL_PLUGIN_DIR}"
if [[ -z "${SRC_DIR}" ]]; then
  if ! command -v curl >/dev/null 2>&1 || ! command -v tar >/dev/null 2>&1; then
    echo "[Error] curl and tar are required for remote installation." >&2
    exit 1
  fi
  TEMP_DIR="$(mktemp -d)"
  TARBALL="${TEMP_DIR}/repo.tar.gz"
  EXTRACT_DIR="${TEMP_DIR}/extracted"
  mkdir -p "${EXTRACT_DIR}"

  TAR_URL="https://codeload.github.com/${REPO}/tar.gz/refs/heads/main"
  LATEST_TAG="$(curl -fsSL --connect-timeout 10 --max-time 15 "https://api.github.com/repos/${REPO}/releases/latest" 2>/dev/null \
    | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{const j=JSON.parse(s);if(j.tag_name)console.log(j.tag_name);}catch{}});" || true)"
  if [[ -n "${LATEST_TAG}" ]]; then
    TAR_URL="https://codeload.github.com/${REPO}/tar.gz/refs/tags/${LATEST_TAG}"
  fi

  echo "[Token Analytics] Downloading: ${TAR_URL}"
  curl -fsSL --connect-timeout 10 --max-time 30 "${TAR_URL}" -o "${TARBALL}"
  tar -xzf "${TARBALL}" -C "${EXTRACT_DIR}"

  FOUND_MANIFEST="$(find "${EXTRACT_DIR}" -maxdepth 4 -name plugin.json | head -n 1 || true)"
  if [[ -z "${FOUND_MANIFEST}" ]]; then
    echo "[Error] Downloaded archive does not contain plugin.json." >&2
    exit 1
  fi
  SRC_DIR="$(dirname "${FOUND_MANIFEST}")"
else
  echo "[Token Analytics] Installing from local directory: ${SRC_DIR}"
fi

mkdir -p "${PLUGINS_ROOT}"
rm -rf "${TARGET_DIR}"
mkdir -p "${TARGET_DIR}"
cp -R "${SRC_DIR}/." "${TARGET_DIR}/"

echo "[Success] Token Analytics installed to ${TARGET_DIR}"
echo "Next step: Restart Antigravity or toggle Token Analytics off and back on in Plugins Manager."
