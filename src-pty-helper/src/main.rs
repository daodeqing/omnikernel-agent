use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use std::io::{self, BufRead, Read, Write};
use std::sync::{Arc, Mutex};
use std::thread;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum RequestFrame {
    Auth {
        token: String,
    },
    Spawn {
        shell: Option<String>,
        cwd: Option<String>,
        cols: Option<u16>,
        rows: Option<u16>,
    },
    Write {
        #[serde(rename = "dataBase64")]
        data_base64: String,
    },
    Resize {
        cols: u16,
        rows: u16,
    },
    Signal {
        signal: String,
    },
    Close,
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum EventFrame {
    Ready {
        version: &'static str,
        backend: &'static str,
        pid: u32,
    },
    Output {
        #[serde(rename = "dataBase64")]
        data_base64: String,
        #[serde(rename = "echoDisabled")]
        echo_disabled: bool,
    },
    Exit {
        #[serde(rename = "exitCode")]
        exit_code: i32,
    },
    Error {
        message: String,
    },
}

fn emit(stdout_lock: &Arc<Mutex<io::Stdout>>, frame: &EventFrame) {
    if let Ok(line) = serde_json::to_string(frame) {
        if let Ok(mut out) = stdout_lock.lock() {
            let _ = writeln!(out, "{}", line);
            let _ = out.flush();
        }
    }
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let ba = a.as_bytes();
    let bb = b.as_bytes();
    if ba.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in ba.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn default_shell() -> String {
    if cfg!(windows) {
        std::env::var("COMSPEC").unwrap_or_else(|_| "powershell.exe".to_string())
    } else {
        std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string())
    }
}

#[cfg(windows)]
mod desktop;

fn main() {
    let expected_token = std::env::var("OMNIKERNEL_PTY_HANDSHAKE").unwrap_or_default();
    if expected_token.len() < 16 {
        eprintln!("Missing or weak OMNIKERNEL_PTY_HANDSHAKE");
        std::process::exit(2);
    }

    let stdout_lock = Arc::new(Mutex::new(io::stdout()));
    let stdin = io::stdin();
    let mut lines = stdin.lock().lines();

    // First frame MUST authenticate over the private parent-child pipe.
    let first = match lines.next() {
        Some(Ok(l)) => l,
        _ => std::process::exit(1),
    };
    match serde_json::from_str::<RequestFrame>(&first) {
        Ok(RequestFrame::Auth { token }) if constant_time_eq(&token, &expected_token) => {}
        _ => {
            emit(
                &stdout_lock,
                &EventFrame::Error {
                    message: "Unauthorized PTY IPC handshake".to_string(),
                },
            );
            std::process::exit(1);
        }
    }

    // A one-shot UIA request uses the same authenticated private pipe. This
    // mode never starts a terminal, interprets shell text or sends keystrokes.
    #[cfg(windows)]
    if std::env::args().nth(1).as_deref() == Some("--desktop-uia") {
        if let Some(Ok(line)) = lines.next() {
            println!("{}", desktop::handle(&line));
        }
        return;
    }

    let mut master: Option<Box<dyn MasterPty + Send>> = None;
    let mut writer: Option<Box<dyn Write + Send>> = None;

    for line_res in lines {
        let line = match line_res {
            Ok(l) => l,
            Err(_) => break,
        };
        if line.trim().is_empty() {
            continue;
        }
        let req = match serde_json::from_str::<RequestFrame>(&line) {
            Ok(r) => r,
            Err(err) => {
                emit(
                    &stdout_lock,
                    &EventFrame::Error {
                        message: format!("Invalid frame: {}", err),
                    },
                );
                continue;
            }
        };

        match req {
            RequestFrame::Auth { .. } => {}
            RequestFrame::Spawn {
                shell,
                cwd,
                cols,
                rows,
            } => {
                let pty_system = native_pty_system();
                let pair = match pty_system.openpty(PtySize {
                    rows: rows.unwrap_or(24).clamp(5, 120),
                    cols: cols.unwrap_or(80).clamp(20, 400),
                    pixel_width: 0,
                    pixel_height: 0,
                }) {
                    Ok(p) => p,
                    Err(err) => {
                        emit(
                            &stdout_lock,
                            &EventFrame::Error {
                                message: format!("openpty failed: {}", err),
                            },
                        );
                        continue;
                    }
                };

                let shell_cmd = shell
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(default_shell);
                let mut cmd = CommandBuilder::new(shell_cmd);
                if let Some(dir) = cwd.filter(|d| !d.trim().is_empty()) {
                    cmd.cwd(dir);
                }
                cmd.env("TERM", "xterm-256color");
                // portable-pty refreshes PATH from the Windows registry. Keep
                // tools available in the actual launcher's session as well.
                #[cfg(windows)]
                if let Some(path) = std::env::var_os("PATH") {
                    cmd.env("PATH", path);
                }
                for key in [
                    "OMNIKERNEL_PTY_HANDSHAKE",
                    "OMNIKERNEL_DAEMON_TOKEN",
                    "OMNIKERNEL_DEFAULT_API_KEY",
                ] {
                    cmd.env_remove(key);
                }

                // A GUI launcher or service may ignore Ctrl+C. Windows passes
                // this flag to children, including the new interactive shell.
                #[cfg(windows)]
                {
                    use windows_sys::Win32::System::Console::SetConsoleCtrlHandler;
                    // SAFETY: a null handler clears only our inheritable flag.
                    if unsafe { SetConsoleCtrlHandler(None, 0) } == 0 {
                        eprintln!(
                            "Cannot restore console control handling: {}",
                            io::Error::last_os_error()
                        );
                    }
                }
                let mut child = match pair.slave.spawn_command(cmd) {
                    Ok(c) => c,
                    Err(err) => {
                        emit(
                            &stdout_lock,
                            &EventFrame::Error {
                                message: format!("spawn failed: {}", err),
                            },
                        );
                        continue;
                    }
                };
                drop(pair.slave);

                let pid = child.process_id().unwrap_or(0);
                let mut reader = match pair.master.try_clone_reader() {
                    Ok(r) => r,
                    Err(err) => {
                        emit(
                            &stdout_lock,
                            &EventFrame::Error {
                                message: format!("reader clone failed: {}", err),
                            },
                        );
                        continue;
                    }
                };
                let w = match pair.master.take_writer() {
                    Ok(w) => w,
                    Err(err) => {
                        emit(
                            &stdout_lock,
                            &EventFrame::Error {
                                message: format!("writer open failed: {}", err),
                            },
                        );
                        continue;
                    }
                };
                master = Some(pair.master);
                writer = Some(w);

                emit(
                    &stdout_lock,
                    &EventFrame::Ready {
                        version: env!("CARGO_PKG_VERSION"),
                        backend: "rust_portable_pty",
                        pid,
                    },
                );

                let out_reader = Arc::clone(&stdout_lock);
                thread::spawn(move || {
                    let mut buf = [0u8; 4096];
                    loop {
                        match reader.read(&mut buf) {
                            Ok(0) => break,
                            Ok(n) => {
                                emit(
                                    &out_reader,
                                    &EventFrame::Output {
                                        data_base64: BASE64.encode(&buf[..n]),
                                        echo_disabled: false,
                                    },
                                );
                            }
                            Err(_) => break,
                        }
                    }
                });

                let out_wait = Arc::clone(&stdout_lock);
                thread::spawn(move || {
                    let exit_code = match child.wait() {
                        Ok(status) => status.exit_code() as i32,
                        Err(_) => -1,
                    };
                    emit(&out_wait, &EventFrame::Exit { exit_code });
                    std::process::exit(0);
                });
            }
            RequestFrame::Write { data_base64 } => {
                if let (Ok(bytes), Some(w)) = (BASE64.decode(data_base64), writer.as_mut()) {
                    let _ = w.write_all(&bytes);
                    let _ = w.flush();
                }
            }
            RequestFrame::Resize { cols, rows } => {
                if let Some(m) = master.as_ref() {
                    let _ = m.resize(PtySize {
                        rows: rows.clamp(5, 120),
                        cols: cols.clamp(20, 400),
                        pixel_width: 0,
                        pixel_height: 0,
                    });
                }
            }
            RequestFrame::Signal { signal } => {
                if signal.eq_ignore_ascii_case("SIGINT") {
                    if let Some(w) = writer.as_mut() {
                        let _ = w.write_all(&[0x03]);
                        let _ = w.flush();
                    }
                } else {
                    break;
                }
            }
            RequestFrame::Close => {
                break;
            }
        }
    }
}
