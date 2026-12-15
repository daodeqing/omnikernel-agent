#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"

export GDK_BACKEND="${GDK_BACKEND:-wayland}"

FORWARD_ARGS=()
for arg in "$@"; do
  case "$arg" in
    --disable-compositing)
      export WEBKIT_DISABLE_COMPOSITING_MODE=1
      ;;
    *)
      FORWARD_ARGS+=("$arg")
      ;;
  esac
done

if [[ "${OMNIKERNEL_DISABLE_COMPOSITING:-0}" == "1" ]]; then
  export WEBKIT_DISABLE_COMPOSITING_MODE=1
fi

if [[ -x "/usr/bin/omnikernel-agent" ]]; then
  exec /usr/bin/omnikernel-agent "${FORWARD_ARGS[@]}"
elif [[ -x "${REPO_DIR}/src-tauri/target/release/omnikernel-agent" ]]; then
  exec "${REPO_DIR}/src-tauri/target/release/omnikernel-agent" "${FORWARD_ARGS[@]}"
fi

NODE_BIN="$(command -v node || true)"
if [[ -z "${NODE_BIN}" && -x "/opt/nvm/current/bin/node" ]]; then
  NODE_BIN="/opt/nvm/current/bin/node"
fi

if [[ -z "${NODE_BIN}" ]]; then
  echo "[omnikernel-wayland] Error: neither omnikernel-agent binary nor node >= 24 was found." >&2
  exit 1
fi

if [[ -f "${REPO_DIR}/scripts/launcher.mjs" ]]; then
  exec "${NODE_BIN}" "${REPO_DIR}/scripts/launcher.mjs" "${FORWARD_ARGS[@]}"
elif [[ -f "/usr/share/omnikernel-agent/scripts/launcher.mjs" ]]; then
  exec "${NODE_BIN}" "/usr/share/omnikernel-agent/scripts/launcher.mjs" "${FORWARD_ARGS[@]}"
fi

echo "[omnikernel-wayland] Error: could not locate launcher.mjs or omnikernel-agent binary." >&2
exit 1
