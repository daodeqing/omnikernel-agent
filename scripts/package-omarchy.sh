#!/usr/bin/env bash
# Package the exact Linux release into an Arch package, without rebuilding or
# fetching a tag. Only the output directory is writable inside the container.
set -euo pipefail
cd "$(dirname "$0")/.."
bundle="$PWD/src-tauri/target/release/bundle"
mkdir -p "$bundle"
output="$(mktemp -d "${RUNNER_TEMP:-/tmp}/omnikernel-arch.XXXXXXXX")"
sudo chown 65534:65534 "$output"
sudo chmod 755 "$output"
image="archlinux:base-devel@sha256:3dde0fca7dc76d464db92f9efeeb5a2d0559719c94b7dbb646b52f73fc1bff5e"
docker run --rm --network none --user nobody --env HOME=/tmp \
  --mount "type=bind,src=$PWD,dst=/project,readonly" \
  --mount "type=bind,src=$output,dst=/out" \
  "$image" bash -euo pipefail -c '
    cd "$(mktemp -d)"
    mkdir src
    ln -s /project src/omnikernel-agent
    cp /project/packaging/arch/PKGBUILD .
    cat >> PKGBUILD <<EOF

# Use the Tauri binaries and Vite assets already produced in this job.
source=()
sha256sums=()
options=("!strip" "!debug")
unset -f prepare build
EOF
    makepkg --noextract --nodeps --noconfirm
    pacman -Qip ./*.pkg.tar.zst
    bsdtar -tf ./*.pkg.tar.zst > entries
    for file in usr/bin/omnikernel-agent usr/bin/omnikernel-wayland \
      usr/lib/omnikernel-agent/{daemon.mjs,omnikernel-node,omnikernel-pty-helper,web-dist/index.html,browser-runtime/index.js,browser-runtime/lib/coreBundle.js,browser-runtime/LICENSE} \
      usr/share/applications/omnikernel-agent.desktop usr/lib/systemd/user/omnikernel-daemon.service; do
      grep -Fxq "$file" entries
    done
    cp ./*.pkg.tar.zst /out/
  '
cp "$output"/*.pkg.tar.zst "$bundle/"
