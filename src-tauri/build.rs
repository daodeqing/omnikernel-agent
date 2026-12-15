use std::path::{Path, PathBuf};
use std::process::Command;

fn is_node_v24_or_newer(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    let Ok(out) = Command::new(path).arg("-v").output() else {
        return false;
    };
    if !out.status.success() {
        return false;
    }
    let raw = String::from_utf8_lossy(&out.stdout);
    let trimmed = raw.trim().trim_start_matches('v');
    let major = trimmed
        .split('.')
        .next()
        .and_then(|seg| seg.parse::<u32>().ok())
        .unwrap_or(0);
    major >= 24
}

fn find_host_node_v24() -> Option<PathBuf> {
    for key in ["OMNIKERNEL_NODE_BINARY", "NODE_BINARY"] {
        if let Ok(val) = std::env::var(key) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                let p = PathBuf::from(trimmed);
                if is_node_v24_or_newer(&p) {
                    return Some(p);
                }
            }
        }
    }

    #[cfg(windows)]
    let bin_name = "node.exe";
    #[cfg(not(windows))]
    let bin_name = "node";

    if let Some(path_os) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_os) {
            let candidate = dir.join(bin_name);
            if is_node_v24_or_newer(&candidate) {
                return Some(candidate);
            }
        }
    }

    let mut fallbacks: Vec<PathBuf> = Vec::new();
    #[cfg(not(windows))]
    {
        fallbacks.push(PathBuf::from("/opt/nvm/current/bin/node"));
        if let Some(home) = std::env::var_os("HOME") {
            fallbacks.push(PathBuf::from(home).join(".nvm/current/bin/node"));
        }
        fallbacks.push(PathBuf::from("/usr/local/bin/node"));
        fallbacks.push(PathBuf::from("/usr/bin/node"));
        fallbacks.push(PathBuf::from("/opt/homebrew/bin/node"));
    }

    #[cfg(windows)]
    {
        if let Ok(pf) = std::env::var("ProgramFiles") {
            fallbacks.push(PathBuf::from(pf).join("nodejs").join("node.exe"));
        }
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            fallbacks.push(PathBuf::from(local).join("Programs").join("nodejs").join("node.exe"));
        }
        fallbacks.push(PathBuf::from(r"C:\Program Files\nodejs\node.exe"));
    }

    fallbacks.into_iter().find(|p| is_node_v24_or_newer(p))
}

fn ensure_node_sidecar_if_missing() {
    let target = std::env::var("TARGET").unwrap_or_default();
    let host = std::env::var("HOST").unwrap_or_default();
    if target.is_empty() {
        return;
    }

    let ext = if target.contains("windows") { ".exe" } else { "" };
    let binaries_dir = PathBuf::from("binaries");
    let dest = binaries_dir.join(format!("omnikernel-node-{target}{ext}"));
    if dest.is_file() {
        return;
    }

    if !host.is_empty() && host != target {
        return;
    }

    if let Some(node_src) = find_host_node_v24() {
        if let Err(err) = std::fs::create_dir_all(&binaries_dir) {
            println!("cargo:warning=Failed to create binaries dir: {err}");
            return;
        }
        match std::fs::copy(&node_src, &dest) {
            Ok(_) => {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = std::fs::set_permissions(&dest, std::fs::Permissions::from_mode(0o755));
                }
            }
            Err(err) => {
                println!(
                    "cargo:warning=Failed to stage Node 24 sidecar from {} to {}: {err}",
                    node_src.display(),
                    dest.display()
                );
            }
        }
    }
}

fn main() {
    ensure_node_sidecar_if_missing();
    tauri_build::build();
}
