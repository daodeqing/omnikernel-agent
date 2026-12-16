use serde::Serialize;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

const DEFAULT_HOST: &str = "127.0.0.1";
const DEFAULT_PORT: u16 = 18700;
const STARTUP_WAIT_TIMEOUT: Duration = Duration::from_secs(15);

static SANDBOX_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonInfo {
    pub base_url: String,
    pub token: String,
    pub is_tauri: bool,
    pub managed_by_tauri: bool,
}

struct DaemonState {
    info: DaemonInfo,
    child: Mutex<Option<Child>>,
}

#[tauri::command]
fn get_daemon_info(state: tauri::State<'_, DaemonState>) -> DaemonInfo {
    state.info.clone()
}

#[tauri::command]
async fn open_sandbox_window(
    app: AppHandle,
    state: tauri::State<'_, DaemonState>,
    url: String,
    title: Option<String>,
) -> Result<String, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err("Sandbox URL cannot be empty".to_string());
    }

    let resolved = if trimmed.starts_with('/') {
        format!("{}{}", state.info.base_url.trim_end_matches('/'), trimmed)
    } else {
        trimmed.to_string()
    };

    let parsed = resolved
        .parse::<tauri::Url>()
        .map_err(|e| format!("Invalid sandbox URL: {e}"))?;

    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" {
        return Err(format!("Unsupported sandbox URL scheme: {scheme}"));
    }

    let Some(host) = parsed.host_str() else {
        return Err("Sandbox URL is missing a host".to_string());
    };
    if host != "127.0.0.1" && host != "localhost" && host != "::1" {
        return Err(format!(
            "Refusing to open non-local sandbox host in desktop pop-out: {host}"
        ));
    }

    let id = SANDBOX_COUNTER.fetch_add(1, Ordering::Relaxed);
    let label = format!("sandbox-{id}");
    let win_title = title
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| "OmniKernel Visual Sandbox".to_string());

    WebviewWindowBuilder::new(&app, &label, WebviewUrl::External(parsed))
        .title(&win_title)
        .inner_size(1160.0, 800.0)
        .min_inner_size(480.0, 420.0)
        .resizable(true)
        .build()
        .map_err(|e| format!("Failed to create sandbox window: {e}"))?;

    Ok(label)
}

fn check_daemon_health(host: &str, port: u16) -> bool {
    let Ok(addr) = format!("{host}:{port}").parse::<SocketAddr>() else {
        return false;
    };

    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(300)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(450)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(450)));

    let request = format!(
        "GET /healthz HTTP/1.1\r\nHost: {host}:{port}\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }

    let mut response = String::new();
    let _ = stream.take(2048).read_to_string(&mut response);

    let first_line = response.lines().next().unwrap_or_default();
    let is_ok_status = first_line.contains(" 200 ");
    let has_ok_payload =
        response.contains("\"ok\":true") || response.contains("\"ok\": true");
    is_ok_status && has_ok_payload
}

fn resolve_or_pick_port() -> u16 {
    if let Some(explicit) = std::env::var("OMNIKERNEL_PORT")
        .ok()
        .and_then(|raw| raw.trim().parse::<u16>().ok())
        .filter(|p| *p > 0)
    {
        return explicit;
    }

    if check_daemon_health(DEFAULT_HOST, DEFAULT_PORT) {
        return DEFAULT_PORT;
    }

    if let Ok(listener) = std::net::TcpListener::bind((DEFAULT_HOST, DEFAULT_PORT)) {
        drop(listener);
        return DEFAULT_PORT;
    }

    if let Ok(listener) = std::net::TcpListener::bind((DEFAULT_HOST, 0)) {
        if let Ok(addr) = listener.local_addr() {
            let port = addr.port();
            if port > 0 {
                return port;
            }
        }
    }

    DEFAULT_PORT
}

fn is_safe_cwd_workspace(dir: &Path, home_dir: Option<&Path>, exe_dir: Option<&Path>) -> bool {
    if dir == Path::new("/") {
        return false;
    }
    if home_dir.is_some_and(|h| h == dir) {
        return false;
    }
    if exe_dir.is_some_and(|e| e == dir) {
        return false;
    }

    #[cfg(unix)]
    {
        let lossy = dir.to_string_lossy();
        if lossy.starts_with("/tmp/.mount_")
            || lossy == "/usr"
            || lossy.starts_with("/usr/")
            || lossy == "/bin"
            || lossy.starts_with("/bin/")
            || lossy == "/sbin"
            || lossy.starts_with("/sbin/")
            || lossy == "/opt"
            || lossy.starts_with("/opt/")
            || lossy == "/etc"
            || lossy.starts_with("/etc/")
            || lossy == "/var"
            || lossy.starts_with("/var/")
        {
            return false;
        }
    }

    #[cfg(windows)]
    {
        let lower = dir.to_string_lossy().to_ascii_lowercase().replace('/', "\\");
        if lower.contains("\\program files")
            || lower.contains("\\windows")
            || lower.contains("\\appdata\\local\\programs")
        {
            return false;
        }
    }

    true
}

fn find_repo_root_from(start: &Path) -> Option<PathBuf> {
    let mut current = Some(start);
    for _ in 0..6 {
        let dir = current?;
        if dir.join("package.json").is_file()
            && (dir.join("dist").join("daemon.mjs").is_file()
                || dir.join(".omnikernel-data").is_dir()
                || dir.join("src").join("daemon").is_dir())
        {
            return Some(dir.to_path_buf());
        }
        current = dir.parent();
    }
    None
}

fn resolve_workspace_and_data_dir(app: &AppHandle) -> (PathBuf, PathBuf) {
    let env_data_dir = std::env::var("OMNIKERNEL_DATA_DIR")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);

    let home_dir = app.path().home_dir().ok();
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()));

    let cwd_repo = std::env::current_dir()
        .ok()
        .and_then(|d| find_repo_root_from(&d));
    let exe_repo = exe_dir.as_deref().and_then(find_repo_root_from);
    let repo_root = cwd_repo.or(exe_repo);

    let workspace_dir = std::env::var("OMNIKERNEL_WORKSPACE_DIR")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .or_else(|| repo_root.clone())
        .or_else(|| {
            std::env::current_dir()
                .ok()
                .filter(|dir| is_safe_cwd_workspace(dir, home_dir.as_deref(), exe_dir.as_deref()))
        })
        .or_else(|| home_dir.as_ref().map(|h| h.join("OmniKernelWorkspace")))
        .unwrap_or_else(|| PathBuf::from("."));

    let _ = fs::create_dir_all(&workspace_dir);

    let systemd_data_dir = home_dir
        .as_ref()
        .map(|h| h.join(".local").join("share").join("omnikernel-agent"))
        .filter(|d| d.join("daemon-token.secret").is_file());

    let data_dir = if let Some(explicit) = env_data_dir {
        explicit
    } else if let Some(ref root) = repo_root {
        root.join(".omnikernel-data")
    } else if let Some(systemd_dir) = systemd_data_dir {
        systemd_dir
    } else if let Ok(app_data) = app.path().app_data_dir() {
        app_data
    } else if let Some(home) = home_dir {
        home.join(".omnikernel-data")
    } else {
        PathBuf::from(".omnikernel-data")
    };

    (workspace_dir, data_dir)
}

#[cfg(unix)]
fn random_32_bytes() -> Result<[u8; 32], String> {
    let mut buf = [0u8; 32];
    let mut file =
        fs::File::open("/dev/urandom").map_err(|e| format!("Failed to open /dev/urandom: {e}"))?;
    file.read_exact(&mut buf)
        .map_err(|e| format!("Failed to read random entropy: {e}"))?;
    Ok(buf)
}

#[cfg(windows)]
#[link(name = "bcrypt")]
extern "system" {
    fn BCryptGenRandom(
        h_algorithm: *mut core::ffi::c_void,
        pb_buffer: *mut u8,
        cb_buffer: u32,
        dw_flags: u32,
    ) -> i32;
}

#[cfg(windows)]
fn random_32_bytes() -> Result<[u8; 32], String> {
    const BCRYPT_USE_SYSTEM_PREFERRED_RNG: u32 = 0x0000_0002;
    let mut buf = [0u8; 32];
    let status = unsafe {
        BCryptGenRandom(
            core::ptr::null_mut(),
            buf.as_mut_ptr(),
            buf.len() as u32,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        )
    };
    if status < 0 {
        return Err(format!("BCryptGenRandom failed with NTSTATUS 0x{status:08x}"));
    }
    Ok(buf)
}

fn encode_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn read_existing_token(secret_path: &Path) -> Option<String> {
    let content = fs::read_to_string(secret_path).ok()?;
    let trimmed = content.trim();
    if trimmed.is_empty() {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(secret_path, fs::Permissions::from_mode(0o600));
    }
    Some(trimmed.to_string())
}

fn ensure_daemon_token(data_dir: &Path) -> Result<String, String> {
    if let Ok(explicit) = std::env::var("OMNIKERNEL_DAEMON_TOKEN") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            return Ok(trimmed.to_string());
        }
    }

    fs::create_dir_all(data_dir)
        .map_err(|e| format!("Failed to create data directory {}: {e}", data_dir.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(data_dir, fs::Permissions::from_mode(0o700));
    }

    let secret_path = data_dir.join("daemon-token.secret");
    if let Some(existing) = read_existing_token(&secret_path) {
        return Ok(existing);
    }

    let token = encode_hex(&random_32_bytes()?);
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }

    match opts.open(&secret_path) {
        Ok(mut file) => {
            file.write_all(format!("{token}\n").as_bytes())
                .map_err(|e| format!("Failed to write daemon token secret: {e}"))?;
        }
        Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
            if let Some(existing) = read_existing_token(&secret_path) {
                return Ok(existing);
            }
            fs::write(&secret_path, format!("{token}\n"))
                .map_err(|e| format!("Failed to rewrite empty daemon token secret: {e}"))?;
        }
        Err(err) => {
            return Err(format!(
                "Failed to create {}: {err}",
                secret_path.display()
            ));
        }
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&secret_path, fs::Permissions::from_mode(0o600));
    }

    Ok(token)
}

fn locate_daemon_mjs(app: &AppHandle) -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("OMNIKERNEL_DAEMON_PATH") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_file() {
                return Some(p);
            }
        }
    }

    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(res_dir) = app.path().resource_dir() {
        candidates.push(res_dir.join("daemon.mjs"));
        candidates.push(res_dir.join("_up_").join("dist").join("daemon.mjs"));
        candidates.push(res_dir.join("dist").join("daemon.mjs"));
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            candidates.push(exe_dir.join("daemon.mjs"));
            candidates.push(exe_dir.join("resources").join("daemon.mjs"));
            #[cfg(debug_assertions)]
            let mut ancestor = Some(exe_dir);
            #[cfg(debug_assertions)]
            for _ in 0..5 {
                if let Some(dir) = ancestor {
                    candidates.push(dir.join("dist").join("daemon.mjs"));
                    ancestor = dir.parent();
                }
            }
        }
    }

    #[cfg(debug_assertions)]
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("dist").join("daemon.mjs"));
        candidates.push(cwd.join("..").join("dist").join("daemon.mjs"));
        candidates.push(cwd.join("daemon.mjs"));
    }

    #[cfg(unix)]
    {
        candidates.push(PathBuf::from("/usr/lib/omnikernel-agent/daemon.mjs"));
        candidates.push(PathBuf::from("/usr/share/omnikernel-agent/dist/daemon.mjs"));
    }

    candidates.into_iter().find(|p| p.is_file())
}

fn locate_web_dist_dir(app: &AppHandle) -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("OMNIKERNEL_WEB_DIST_DIR") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.join("index.html").is_file() {
                return Some(p);
            }
        }
    }

    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(res_dir) = app.path().resource_dir() {
        candidates.push(res_dir.join("web-dist"));
        candidates.push(res_dir.join("_up_").join("web").join("dist"));
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            candidates.push(exe_dir.join("web-dist"));
            candidates.push(exe_dir.join("resources").join("web-dist"));
            #[cfg(debug_assertions)]
            let mut ancestor = Some(exe_dir);
            #[cfg(debug_assertions)]
            for _ in 0..5 {
                if let Some(dir) = ancestor {
                    candidates.push(dir.join("web").join("dist"));
                    ancestor = dir.parent();
                }
            }
        }
    }

    #[cfg(debug_assertions)]
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("web").join("dist"));
        candidates.push(cwd.join("..").join("web").join("dist"));
        candidates.push(cwd.join("web-dist"));
    }

    #[cfg(unix)]
    {
        candidates.push(PathBuf::from("/usr/lib/omnikernel-agent/web-dist"));
        candidates.push(PathBuf::from("/usr/share/omnikernel-agent/web/dist"));
    }

    candidates
        .into_iter()
        .find(|dir| dir.join("index.html").is_file())
}

fn is_executable_file(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = fs::metadata(path) {
            return (meta.permissions().mode() & 0o111) != 0;
        }
    }
    true
}

fn is_node_v24_or_newer(path: &Path) -> bool {
    if !is_executable_file(path) {
        return false;
    }
    let Ok(out) = Command::new(path)
        .arg("-v")
        .stdin(Stdio::null())
        .output()
    else {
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

fn locate_node_binary(app: &AppHandle) -> Option<PathBuf> {
    for env_key in ["OMNIKERNEL_NODE_BINARY", "NODE_BINARY"] {
        if let Ok(val) = std::env::var(env_key) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                let p = PathBuf::from(trimmed);
                if is_executable_file(&p) {
                    return Some(p);
                }
            }
        }
    }

    if let Some(found) = locate_bundled_binary(app, "omnikernel-node") {
        return Some(found);
    }
    locate_system_node(app)
}

fn locate_bundled_binary(app: &AppHandle, name: &str) -> Option<PathBuf> {
    let filename = format!("{}{}", name, std::env::consts::EXE_SUFFIX);
    let sidecar_name = filename.as_str();

    let mut sidecar_candidates: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            sidecar_candidates.push(exe_dir.join(sidecar_name));
            sidecar_candidates.push(exe_dir.join("binaries").join(sidecar_name));
        }
    }
    if let Ok(res_dir) = app.path().resource_dir() {
        sidecar_candidates.push(res_dir.join(sidecar_name));
        sidecar_candidates.push(res_dir.join("binaries").join(sidecar_name));
    }
    #[cfg(unix)]
    {
        sidecar_candidates.push(PathBuf::from("/usr/lib/omnikernel-agent").join(sidecar_name));
    }

    sidecar_candidates.into_iter().find(|p| is_executable_file(p))
}

fn locate_system_node(_app: &AppHandle) -> Option<PathBuf> {
    // 2. Fallback to host system Node >= 24 (dev builds / legacy installs)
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
        if let Ok(home) = _app.path().home_dir() {
            fallbacks.push(home.join(".nvm").join("current").join("bin").join("node"));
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
            fallbacks.push(
                PathBuf::from(local)
                    .join("Programs")
                    .join("nodejs")
                    .join("node.exe"),
            );
        }
        fallbacks.push(PathBuf::from(r"C:\Program Files\nodejs\node.exe"));
    }

    fallbacks.into_iter().find(|p| is_node_v24_or_newer(p))
}

fn read_log_tail(data_dir: &Path, max_lines: usize) -> String {
    let log_path = data_dir.join("daemon.log");
    let Ok(content) = fs::read_to_string(&log_path) else {
        return String::new();
    };
    let lines: Vec<&str> = content.lines().collect();
    let start = lines.len().saturating_sub(max_lines);
    lines[start..].join("\n")
}

fn ensure_or_spawn_daemon(app: &AppHandle) -> Result<(DaemonInfo, Option<Child>), String> {
    let port = resolve_or_pick_port();
    let base_url = format!("http://{DEFAULT_HOST}:{port}");
    let (workspace_dir, data_dir) = resolve_workspace_and_data_dir(app);

    if check_daemon_health(DEFAULT_HOST, port) {
        let token = ensure_daemon_token(&data_dir)?;
        return Ok((
            DaemonInfo {
                base_url,
                token,
                is_tauri: true,
                managed_by_tauri: false,
            },
            None,
        ));
    }

    let token = ensure_daemon_token(&data_dir)?;
    let daemon_entry = locate_daemon_mjs(app).ok_or_else(|| {
        "Unable to locate bundled daemon.mjs runtime asset.".to_string()
    })?;
    let node_bin = locate_node_binary(app).ok_or_else(|| {
        "Unable to locate bundled omnikernel-node runtime or system Node.js (>= 24).".to_string()
    })?;

    let mut cmd = Command::new(&node_bin);
    // Tauri can return a verbatim Windows path even for a short drive path.
    // Node 24's entry resolver treats the drive in that form as a filename.
    // Only simplify when Windows will resolve both forms to the same path.
    cmd.arg(dunce::simplified(&daemon_entry))
        .current_dir(dunce::simplified(&workspace_dir))
        .env("OMNIKERNEL_HOST", DEFAULT_HOST)
        .env("OMNIKERNEL_PORT", port.to_string())
        .env("OMNIKERNEL_DATA_DIR", dunce::simplified(&data_dir))
        .env("OMNIKERNEL_WORKSPACE_DIR", dunce::simplified(&workspace_dir))
        .env("OMNIKERNEL_DAEMON_TOKEN", &token)
        .env("OMNIKERNEL_DAEMON_LOG_MANAGED", "1")
        .stdin(Stdio::null())
        .stdout(daemon_log_stdio(&data_dir))
        .stderr(daemon_log_stdio(&data_dir));

    if let Some(helper) = locate_bundled_binary(app, "omnikernel-pty-helper") {
        cmd.env("OMNIKERNEL_PTY_HELPER_BIN", dunce::simplified(&helper));
    }
    if let Some(web_dist) = locate_web_dist_dir(app) {
        cmd.env("OMNIKERNEL_WEB_DIST_DIR", dunce::simplified(&web_dist));
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd.spawn().map_err(|e| {
        format!(
            "Failed to spawn OmniKernel daemon ({} {}): {e}",
            node_bin.display(),
            daemon_entry.display()
        )
    })?;

    let deadline = Instant::now() + STARTUP_WAIT_TIMEOUT;
    while Instant::now() < deadline {
        if check_daemon_health(DEFAULT_HOST, port) {
            return Ok((
                DaemonInfo {
                    base_url,
                    token,
                    is_tauri: true,
                    managed_by_tauri: true,
                },
                Some(child),
            ));
        }

        if let Ok(Some(status)) = child.try_wait() {
            let tail = read_log_tail(&data_dir, 20);
            return Err(format!(
                "OmniKernel daemon exited early during startup with status: {status}\n{tail}"
            ));
        }

        std::thread::sleep(Duration::from_millis(100));
    }

    let _ = child.kill();
    let _ = child.wait();
    let tail = read_log_tail(&data_dir, 20);
    Err(format!(
        "Timed out after {}s waiting for OmniKernel daemon healthcheck at {base_url}/healthz\n{tail}",
        STARTUP_WAIT_TIMEOUT.as_secs()
    ))
}

fn terminate_child(child: &mut Child) {
    if matches!(child.try_wait(), Ok(Some(_))) {
        return;
    }

    #[cfg(unix)]
    {
        let pid_str = child.id().to_string();
        let _ = Command::new("kill")
            .args(["-TERM", &pid_str])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();

        let deadline = Instant::now() + Duration::from_millis(800);
        while Instant::now() < deadline {
            if matches!(child.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    let _ = child.kill();
    let _ = child.wait();
}

static QUIT_REQUESTED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static TRAY_ACTIVE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn daemon_log_stdio(data_dir: &std::path::Path) -> Stdio {
    let _ = std::fs::create_dir_all(data_dir);
    let log_path = data_dir.join("daemon.log");
    if let Ok(meta) = std::fs::metadata(&log_path) {
        if meta.len() > 2 * 1024 * 1024 {
            if let Ok(bytes) = std::fs::read(&log_path) {
                let start = bytes.len().saturating_sub(512 * 1024);
                let _ = std::fs::write(&log_path, &bytes[start..]);
            }
        }
    }
    std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map(Stdio::from)
        .unwrap_or_else(|_| Stdio::null())
}

fn focus_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn terminate_daemon_state(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<DaemonState>() {
        if let Ok(mut guard) = state.child.lock() {
            if let Some(mut child) = guard.take() {
                terminate_child(&mut child);
            }
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_autostart::Builder::new().build())
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .setup(|app| {
            let (daemon_info, child) = ensure_or_spawn_daemon(app.handle())
                .map_err(|e| Box::<dyn std::error::Error>::from(e))?;

            let init_payload = serde_json::to_string(&daemon_info)
                .map_err(|e| Box::<dyn std::error::Error>::from(e))?;
            let init_script = format!("window.__OMNIKERNEL_DAEMON__ = {init_payload};");

            app.manage(DaemonState {
                info: daemon_info,
                child: Mutex::new(child),
            });

            if let Some(win_cfg) = app.config().app.windows.first().cloned() {
                WebviewWindowBuilder::from_config(app.handle(), &win_cfg)?
                    .initialization_script(&init_script)
                    .build()?;
            } else {
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .title("OmniKernel Agent")
                    .inner_size(1440.0, 900.0)
                    .min_inner_size(600.0, 540.0)
                    .resizable(true)
                    .initialization_script(&init_script)
                    .build()?;
            }

            let show_item =
                tauri::menu::MenuItem::with_id(app, "show", "打开主窗口", true, None::<&str>)?;
            let new_task_item = tauri::menu::MenuItem::with_id(
                app,
                "new_session",
                "新建任务 / 显示窗口",
                true,
                None::<&str>,
            )?;
            let quit_item = tauri::menu::MenuItem::with_id(
                app,
                "quit",
                "完全退出 OmniKernel",
                true,
                None::<&str>,
            )?;
            let tray_menu =
                tauri::menu::Menu::with_items(app, &[&show_item, &new_task_item, &quit_item])?;

            let mut tray_builder = tauri::tray::TrayIconBuilder::with_id("omnikernel-tray")
                .tooltip("OmniKernel Agent")
                .menu(&tray_menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => focus_main_window(app),
                    "new_session" => {
                        focus_main_window(app);
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.eval(
                                "document.querySelector('button[title*=\"新建\"]')?.click();",
                            );
                        }
                    }
                    "quit" => {
                        QUIT_REQUESTED.store(true, std::sync::atomic::Ordering::SeqCst);
                        terminate_daemon_state(app);
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let tauri::tray::TrayIconEvent::Click {
                        button: tauri::tray::MouseButton::Left,
                        button_state: tauri::tray::MouseButtonState::Up,
                        ..
                    } = event
                    {
                        focus_main_window(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }

            match tray_builder.build(app) {
                Ok(_) => TRAY_ACTIVE.store(true, std::sync::atomic::Ordering::SeqCst),
                Err(err) => eprintln!("[OmniKernel] tray init skipped: {err}"),
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    if TRAY_ACTIVE.load(std::sync::atomic::Ordering::SeqCst)
                        && !QUIT_REQUESTED.load(std::sync::atomic::Ordering::SeqCst)
                    {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_daemon_info,
            open_sandbox_window
        ])
        .build(tauri::generate_context!())
        .expect("error while building OmniKernel Agent Tauri application");

    app.run(|app_handle, event| match event {
        RunEvent::ExitRequested { api, .. } => {
            if TRAY_ACTIVE.load(std::sync::atomic::Ordering::SeqCst)
                && !QUIT_REQUESTED.load(std::sync::atomic::Ordering::SeqCst)
            {
                api.prevent_exit();
            }
        }
        RunEvent::Exit => {
            terminate_daemon_state(app_handle);
        }
        _ => {}
    });
}
