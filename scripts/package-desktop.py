"""Create portable archives from a native build and validate every payload file."""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import tarfile
import zipfile

ROOT = Path(__file__).resolve().parent.parent
RELEASE = ROOT / "src-tauri" / "target" / "release"
BUNDLE = RELEASE / "bundle"
WINDOWS = os.name == "nt"
VERSION = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]


def digest(stream) -> str:
    result = hashlib.sha256()
    for chunk in iter(lambda: stream.read(1024 * 1024), b""):
        result.update(chunk)
    return result.hexdigest()


def file_hash(filename: Path) -> str:
    with filename.open("rb") as stream:
        return digest(stream)


def payload() -> dict[str, Path]:
    ext = ".exe" if WINDOWS else ""
    files = {name + ext: RELEASE / (name + ext)
             for name in ("omnikernel-agent", "omnikernel-node", "omnikernel-pty-helper")}
    files["daemon.mjs"] = ROOT / "dist" / "daemon.mjs"
    files["LICENSE"] = ROOT / "LICENSE"
    web = ROOT / "web" / "dist"
    files.update({"web-dist/" + p.relative_to(web).as_posix(): p
                  for p in sorted(web.rglob("*")) if p.is_file()})
    if "web-dist/index.html" not in files or not any(name.endswith(".js") for name in files):
        raise ValueError("Missing frontend entry or assets")
    for name, source in files.items():
        if not source.is_file() or not source.stat().st_size or source.is_symlink():
            raise ValueError("Invalid payload file " + name)
    return files


def portable() -> Path:
    files = payload()
    hashes = {name: file_hash(source) for name, source in files.items()}
    BUNDLE.mkdir(parents=True, exist_ok=True)
    if WINDOWS:
        dest = BUNDLE / "OmniKernel-Agent-windows-x64-portable.zip"
        with zipfile.ZipFile(dest, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for name, source in files.items():
                archive.write(source, name)
        with zipfile.ZipFile(dest) as archive:
            actual = {item.filename: digest(archive.open(item)) for item in archive.infolist()}
    else:
        dest = BUNDLE / "OmniKernel-Agent-linux-x64-portable.tar.gz"
        prefix = "OmniKernel-Agent-linux-x64/"
        launcher = b"""#!/usr/bin/env bash
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ -n "${WAYLAND_DISPLAY:-}" ]]; then export GDK_BACKEND="${GDK_BACKEND:-wayland}"; fi
exec "${DIR}/omnikernel-agent" "$@"
"""
        hashes["OmniKernel.sh"] = hashlib.sha256(launcher).hexdigest()
        with tarfile.open(dest, "w:gz", compresslevel=6) as archive:
            for name, source in files.items():
                item = archive.gettarinfo(str(source), prefix + name)
                if name.startswith("omnikernel-"):
                    item.mode = 0o755
                with source.open("rb") as stream:
                    archive.addfile(item, stream)
            item = tarfile.TarInfo(prefix + "OmniKernel.sh")
            item.mode = 0o755
            item.size = len(launcher)
            archive.addfile(item, io.BytesIO(launcher))
        with tarfile.open(dest) as archive:
            actual = {}
            for entry in archive:
                if not entry.isfile() or not entry.name.startswith(prefix):
                    raise ValueError("Unexpected member " + entry.name)
                name = entry.name[len(prefix):]
                if name.startswith("omnikernel-") or name == "OmniKernel.sh":
                    if not entry.mode & 0o111:
                        raise ValueError("Not executable " + name)
                actual[name] = digest(archive.extractfile(entry))
    if actual != hashes:
        raise ValueError("Portable archive differs from the verified desktop payload")
    print("Verified portable archive", dest.name, len(hashes), "files")
    return dest


def installers() -> list[Path]:
    formats = ({"nsis/*.exe": b"MZ", "msi/*.msi": bytes.fromhex("d0cf11e0a1b11ae1")} if WINDOWS else
               {"deb/*.deb": b"!<arch>\n", "appimage/*.AppImage": b"\x7fELF", "*.pkg.tar.zst": bytes.fromhex("28b52ffd")})
    outputs = []
    for pattern, signature in formats.items():
        matches = list(BUNDLE.glob(pattern))
        if len(matches) != 1:
            raise ValueError(f"Expected one {pattern} installer, found {len(matches)}")
        package = matches[0]
        with package.open("rb") as stream:
            if not stream.read(16).startswith(signature) or package.stat().st_size < 1024 * 1024:
                raise ValueError("Invalid package " + package.name)
        if VERSION not in package.name:
            raise ValueError("Unexpected version in " + package.name)
        outputs.append(package)
    return outputs


if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument("--portable-only", action="store_true", help="For local Tauri --no-bundle checks")
    options = args.parse_args()
    archives = [portable()]
    if not options.portable_only:
        archives.extend(installers())
    sums = "".join(f"{file_hash(p)}  {p.name}\n" for p in archives)
    (BUNDLE / "SHA256SUMS.txt").write_text(sums, encoding="utf-8")
    print(sums, end="")
