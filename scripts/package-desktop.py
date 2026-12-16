"""Create portable archives from a native build and validate every payload file."""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import tarfile
import tempfile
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
    driver = ROOT / "dist" / "browser-runtime"
    files.update({"browser-runtime/" + p.relative_to(driver).as_posix(): p
                  for p in sorted(driver.rglob("*")) if p.is_file()})
    for entry in ("index.js", "package.json", "lib/coreBundle.js", "lib/utilsBundle.js", "LICENSE", "NOTICE"):
        if "browser-runtime/" + entry not in files:
            raise ValueError("Missing browser driver file " + entry)
    web = ROOT / "web" / "dist"
    files.update({"web-dist/" + p.relative_to(web).as_posix(): p
                  for p in sorted(web.rglob("*")) if p.is_file()})
    if "web-dist/index.html" not in files or not any(name.startswith("web-dist/") and name.endswith(".js") for name in files):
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


def matches_launcher(source: Path, extracted: Path, suffix: str) -> bool:
    # Tauri patches this fixed-width marker once for each bundler, then
    # restores the unbundled binary. The rest must match byte for byte.
    original = source.read_bytes()
    code = {".exe": b"NSS", ".msi": b"MSI", ".deb": b"DEB"}[suffix]
    prefix = b"__TAURI_BUNDLE_TYPE_VAR_"
    if prefix + b"UNK" not in original:
        raise ValueError("Missing Tauri bundle type marker in unbundled app")
    return extracted.read_bytes() == original.replace(prefix + b"UNK", prefix + code, 1)


def elf_code(filename: Path) -> str:
    # linuxdeploy may rewrite ELF paths and strip symbols. Compare compiled
    # machine code separately from those mutable ELF sections.
    with tempfile.TemporaryDirectory(prefix="omni-code-") as directory:
        code = Path(directory) / "program.bin"
        subprocess.run(["objcopy", "-O", "binary", "--only-section=.text", str(filename), str(code)],
                       check=True, timeout=60)
        if code.stat().st_size == 0:
            raise ValueError(f"Missing ELF code in {filename}")
        return file_hash(code)


def inspect_installers(packages: list[Path]) -> None:
    """Read installer payloads independently of Tauri's build directory."""
    files = payload()
    for package in packages:
        if package.suffix not in (".exe", ".msi", ".AppImage", ".deb"):
            continue  # Arch contents are checked by makepkg and bsdtar.
        with tempfile.TemporaryDirectory(prefix="omni-installer-") as directory:
            target = Path(directory)
            if package.suffix == ".exe":
                command = ["7z", "x", "-y", "-o" + directory, str(package)]
            elif package.suffix == ".msi":
                # Administrative extraction does not install or register the app.
                command = ["msiexec.exe", "/a", str(package), "/qn", "TARGETDIR=" + directory]
            elif package.suffix == ".deb":
                command = ["dpkg-deb", "-x", str(package), directory]
            else:
                command = [str(package), "--appimage-extract"]
            subprocess.run(command, cwd=directory, check=True, timeout=120, stdout=subprocess.DEVNULL)
            for name, source in files.items():
                if name == "LICENSE":
                    continue
                candidates = [item for item in target.rglob(Path(name).name)
                              if item.is_file() and item.as_posix().endswith("/" + name)]
                if not candidates:
                    raise ValueError(f"Missing {name} in {package.name}")
                if package.suffix == ".AppImage" and name.startswith("omnikernel-"):
                    if not any(item.stat().st_mode & 0o111 and elf_code(item) == elf_code(source)
                               for item in candidates):
                        raise ValueError(f"Invalid machine code or mode in AppImage: {name}")
                elif name in ("omnikernel-agent", "omnikernel-agent.exe"):
                    if not any(matches_launcher(source, item, package.suffix) for item in candidates):
                        raise ValueError(f"Unexpected launcher or bundle type in {package.name}")
                elif not any(file_hash(item) == file_hash(source) for item in candidates):
                    raise ValueError(f"Unexpected {name} in {package.name}")
            print("Verified extracted installer payload", package.name)


if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument("--portable-only", action="store_true", help="For local Tauri --no-bundle checks")
    options = args.parse_args()
    archives = [portable()]
    if not options.portable_only:
        packages = installers()
        inspect_installers(packages)
        archives.extend(packages)
    sums = "".join(f"{file_hash(p)}  {p.relative_to(BUNDLE).as_posix()}\n" for p in archives)
    (BUNDLE / "SHA256SUMS.txt").write_text(sums, encoding="utf-8", newline="\n")
    print(sums, end="")
