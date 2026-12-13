#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

NODE_BIN="$(command -v node || true)"
if [[ -z "${NODE_BIN}" && -x "/opt/nvm/current/bin/node" ]]; then
  NODE_BIN="/opt/nvm/current/bin/node"
fi

if [[ -z "${NODE_BIN}" ]]; then
  echo "[omarchy-install] Error: node not found in PATH. Install Node.js >= 24 first." >&2
  exit 1
fi

NODE_MAJOR="$("${NODE_BIN}" -e "console.log(process.versions.node.split('.')[0])")"
if (( NODE_MAJOR < 24 )); then
  echo "[omarchy-install] Error: Node.js >= 24 required, found $("${NODE_BIN}" -v)." >&2
  exit 1
fi

APP_DIR="${HOME}/.local/share/applications"
ICON_DIR="${HOME}/.local/share/icons/hicolor/scalable/apps"
SYSTEMD_USER_DIR="${HOME}/.config/systemd/user"
BIN_DIR="${HOME}/.local/bin"

mkdir -p "${APP_DIR}" "${ICON_DIR}" "${SYSTEMD_USER_DIR}" "${BIN_DIR}"

# Install icon (prefer repo favicon.svg if generated, else minimal monochrome emblem)
ICON_DEST="${ICON_DIR}/omnikernel-agent.svg"
if [[ -f "${REPO_DIR}/web/public/favicon.svg" ]]; then
  cp "${REPO_DIR}/web/public/favicon.svg" "${ICON_DEST}"
else
  cat > "${ICON_DEST}" <<'EOF'
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <rect width="64" height="64" rx="14" fill="#0d0f14"/>
  <polygon points="32,10 52,21 52,43 32,54 12,43 12,21" stroke="#58a6ff" stroke-width="3.5" fill="none"/>
  <circle cx="32" cy="32" r="7" fill="#58a6ff"/>
</svg>
EOF
fi

# 1. Wayland wrapper (~/.local/bin/omnikernel-wayland)
WRAPPER_PATH="${BIN_DIR}/omnikernel-wayland"
cat > "${WRAPPER_PATH}" <<EOF
#!/usr/bin/env bash
set -euo pipefail

export GDK_BACKEND="\${GDK_BACKEND:-wayland}"
export OMNIKERNEL_REPO_DIR="\${OMNIKERNEL_REPO_DIR:-${REPO_DIR}}"

FORWARD_ARGS=()
for arg in "\$@"; do
  case "\$arg" in
    --disable-compositing)
      export WEBKIT_DISABLE_COMPOSITING_MODE=1
      ;;
    *)
      FORWARD_ARGS+=("\$arg")
      ;;
  esac
done

if [[ "\${OMNIKERNEL_DISABLE_COMPOSITING:-0}" == "1" ]]; then
  export WEBKIT_DISABLE_COMPOSITING_MODE=1
fi

if [[ -x "${BIN_DIR}/omnikernel-desktop" ]]; then
  exec "${BIN_DIR}/omnikernel-desktop" "\${FORWARD_ARGS[@]}"
elif command -v omnikernel-desktop >/dev/null 2>&1; then
  exec omnikernel-desktop "\${FORWARD_ARGS[@]}"
else
  exec "${NODE_BIN}" "${REPO_DIR}/scripts/launcher.mjs" "\${FORWARD_ARGS[@]}"
fi
EOF
chmod +x "${WRAPPER_PATH}"

# 2. Walker / XDG Desktop entry (~/.local/share/applications/omnikernel-agent.desktop)
DESKTOP_PATH="${APP_DIR}/omnikernel-agent.desktop"
cat > "${DESKTOP_PATH}" <<EOF
[Desktop Entry]
Type=Application
Name=OmniKernel Agent
GenericName=Microkernel AI Agent Client
Comment=Zero-bloat dual-mode AI Agent Cockpit & Visual Studio
Exec=${WRAPPER_PATH}
Icon=${ICON_DEST}
Terminal=false
Categories=Development;Utility;
Keywords=AI;Agent;Code;OmniKernel;Hyprland;
StartupNotify=true
StartupWMClass=omnikernel-agent
EOF

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "${APP_DIR}" >/dev/null 2>&1 || true
fi

# 3. systemd --user daemon unit (~/.config/systemd/user/omnikernel-daemon.service)
SERVICE_PATH="${SYSTEMD_USER_DIR}/omnikernel-daemon.service"
cat > "${SERVICE_PATH}" <<EOF
[Unit]
Description=OmniKernel Agent Microkernel Daemon
After=network-online.target

[Service]
Type=simple
WorkingDirectory=${REPO_DIR}
ExecStart=${NODE_BIN} ${REPO_DIR}/dist/daemon.mjs
Environment=OMNIKERNEL_HOST=127.0.0.1
Environment=OMNIKERNEL_PORT=18700
Restart=on-failure
RestartSec=2

[Install]
WantedBy=default.target
EOF

if command -v systemctl >/dev/null 2>&1; then
  systemctl --user daemon-reload >/dev/null 2>&1 || true
fi

echo ""
echo "OmniKernel Agent Omarchy integration installed:"
echo "  - Desktop Entry (Walker Super+Space): ${DESKTOP_PATH}"
echo "  - Systemd User Service:               ${SERVICE_PATH}"
echo "  - Wayland Wrapper:                    ${WRAPPER_PATH}"
echo ""
echo "Next steps:"
echo "  1. Ensure build exists: cd \"${REPO_DIR}\" && npm run build"
echo "  2. Enable background daemon:"
echo "       systemctl --user enable --now omnikernel-daemon.service"
echo ""
echo "Copy-pasteable Hyprland config (~/.config/hypr/hyprland.conf or bindings.conf):"
cat <<'HYPR'
# --- OmniKernel Agent Hyprland Rules & Keybinding ---
windowrulev2 = tile, class:^(omnikernel-agent|chrome-127\.0\.0\.1.*)$
windowrulev2 = opacity 0.97 0.93, class:^(omnikernel-agent|chrome-127\.0\.0\.1.*)$
windowrulev2 = focusonactivate, class:^(omnikernel-agent|chrome-127\.0\.0\.1.*)$
bind = SUPER SHIFT, A, exec, ~/.local/bin/omnikernel-wayland
# If you experience blank WebKit frames on NVIDIA/VM GPUs, use:
# bind = SUPER SHIFT, A, exec, ~/.local/bin/omnikernel-wayland --disable-compositing
HYPR
