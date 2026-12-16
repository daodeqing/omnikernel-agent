//! UI Automation acceptance target. Not shipped. No files or network.
//! A separate process reports the state of its own standard Win32 controls.
#[cfg(not(windows))]
fn main() {}

#[cfg(windows)]
fn main() {
    use std::{
        io::Read,
        ptr::null_mut,
        thread,
        time::{Duration, Instant},
    };
    use windows_sys::{
        w,
        Win32::{System::LibraryLoader::GetModuleHandleW, UI::WindowsAndMessaging::*},
    };
    let title = format!("OmniKernel UIA {}", std::process::id());
    let title_w: Vec<u16> = title.encode_utf16().chain([0]).collect();
    unsafe {
        let instance = GetModuleHandleW(null_mut());
        let parent = CreateWindowExW(
            0,
            w!("STATIC"),
            title_w.as_ptr(),
            WS_OVERLAPPEDWINDOW | WS_VISIBLE,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            420,
            200,
            null_mut(),
            null_mut(),
            instance,
            null_mut(),
        );
        assert!(!parent.is_null());
        let edit = CreateWindowExW(
            0,
            w!("EDIT"),
            w!("Note "),
            WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP,
            20,
            20,
            345,
            30,
            parent,
            101 as _,
            instance,
            null_mut(),
        );
        let check = CreateWindowExW(
            0,
            w!("BUTTON"),
            w!("Preview"),
            WS_CHILD | WS_VISIBLE | BS_AUTOCHECKBOX as u32,
            20,
            65,
            250,
            25,
            parent,
            102 as _,
            instance,
            null_mut(),
        );
        let hidden = CreateWindowExW(
            0,
            w!("EDIT"),
            w!("hidden-fixture-value"),
            WS_CHILD | WS_VISIBLE | WS_BORDER | ES_PASSWORD as u32,
            20,
            105,
            200,
            24,
            parent,
            103 as _,
            instance,
            null_mut(),
        );
        assert!(!edit.is_null() && !check.is_null() && !hidden.is_null());
        // The runner hides console windows. Only this test surface is shown.
        ShowWindow(parent, SW_SHOWNOACTIVATE);
        let raw = parent as usize;
        thread::spawn(move || {
            let mut byte = [0u8];
            let _ = std::io::stdin().read(&mut byte);
            PostMessageW(raw as _, WM_CLOSE, 0, 0);
        });
        let start = Instant::now();
        let mut msg = std::mem::zeroed();
        let mut previous = String::new();
        while IsWindow(parent) != 0 && start.elapsed().as_secs() < 150 {
            while PeekMessageW(&mut msg, null_mut(), 0, 0, PM_REMOVE) != 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            if IsWindow(edit) == 0 {
                break;
            }
            let mut text = [0u16; 512];
            let n = GetWindowTextW(edit, text.as_mut_ptr(), text.len() as i32);
            let state = serde_json::json!({
                "title": title, "note": String::from_utf16_lossy(&text[..n as usize]),
                "checked": SendMessageW(check, BM_GETCHECK, 0, 0) != 0,
            })
            .to_string();
            if previous != state {
                println!("{state}");
                previous = state;
            }
            thread::sleep(Duration::from_millis(15));
        }
    }
}
