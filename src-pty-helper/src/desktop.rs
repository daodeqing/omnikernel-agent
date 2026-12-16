//! One request per process. Only UI Automation patterns on a user-selected,
//! visible window. Never inject global input, use the clipboard, or capture pixels.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::hash::{DefaultHasher, Hash, Hasher};
use windows::{
    core::{BOOL, BSTR, PWSTR},
    Win32::{
        Foundation::{CloseHandle, FILETIME, HANDLE, HWND, LPARAM},
        Storage::Packaging::Appx::GetPackageFamilyName,
        System::{
            Com::{
                CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
                COINIT_MULTITHREADED,
            },
            StationsAndDesktops::*,
            Threading::{
                GetProcessTimes, OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
                PROCESS_QUERY_LIMITED_INFORMATION,
            },
        },
        UI::{Accessibility::*, Input::KeyboardAndMouse::IsWindowEnabled, WindowsAndMessaging::*},
    },
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    mode: String,
    window: Option<String>,
    control: Option<Control>,
    text: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, PartialEq)]
struct Control {
    id: String,
    label: String,
    kind: String,
    value: String,
}

#[derive(Serialize)]
struct Target {
    id: String,
    title: String,
    app: String,
    #[serde(skip)]
    hwnd: usize,
    #[serde(skip)]
    pid: u32,
}

fn fingerprint(data: impl Hash) -> String {
    let mut h = DefaultHasher::new();
    data.hash(&mut h);
    format!("{:016x}", h.finish())
}

fn sensitive(s: &str) -> bool {
    let s = s.to_lowercase();
    [
        "password",
        "passcode",
        "token",
        "credential",
        "sign in",
        "secret",
        "api key",
        "sk-",
        "login",
        "密码",
        "密钥",
        "口令",
        "验证码",
        "登录",
        "凭据",
    ]
    .iter()
    .any(|v| s.contains(v))
}

unsafe fn on_user_desktop() -> bool {
    let Ok(desk) = OpenInputDesktop(DESKTOP_CONTROL_FLAGS(0), false, DESKTOP_READOBJECTS) else {
        return false;
    };
    let mut buf = [0u16; 128];
    let ok = GetUserObjectInformationW(
        HANDLE(desk.0),
        UOI_NAME,
        Some(buf.as_mut_ptr().cast()),
        std::mem::size_of_val(&buf) as u32,
        None,
    )
    .is_ok();
    let _ = CloseDesktop(desk);
    ok && String::from_utf16_lossy(&buf[..buf.iter().position(|&c| c == 0).unwrap_or(buf.len())])
        .eq_ignore_ascii_case("Default")
}

unsafe fn identity(hwnd: HWND, packaged_calculator: bool) -> Option<(u32, FILETIME, String)> {
    let mut pid = 0;
    GetWindowThreadProcessId(hwnd, Some(&mut pid));
    let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
    let mut path = [0u16; 2048];
    let mut n = path.len() as u32;
    let mut created = FILETIME::default();
    let mut exit = FILETIME::default();
    let mut kernel = FILETIME::default();
    let mut user = FILETIME::default();
    let image = QueryFullProcessImageNameW(
        process,
        PROCESS_NAME_WIN32,
        PWSTR(path.as_mut_ptr()),
        &mut n,
    );
    let time = GetProcessTimes(process, &mut created, &mut exit, &mut kernel, &mut user);
    let package_ok = if packaged_calculator {
        let mut family = [0u16; 128];
        let mut size = family.len() as u32;
        GetPackageFamilyName(process, &mut size, Some(PWSTR(family.as_mut_ptr()))).is_ok()
            && String::from_utf16_lossy(
                &family[..family.iter().position(|&c| c == 0).unwrap_or(family.len())],
            )
            .eq_ignore_ascii_case("Microsoft.WindowsCalculator_8wekyb3d8bbwe")
    } else {
        true
    };
    let _ = CloseHandle(process);
    if !package_ok {
        return None;
    }
    image.ok()?;
    time.ok()?;
    let app = String::from_utf16_lossy(&path[..n as usize])
        .rsplit('\\')
        .next()?
        .to_ascii_lowercase();
    Some((pid, created, app))
}

// On Windows 11 a top-level ApplicationFrameHost can own the frame, while
// the Calculator package owns its child controls. Never grant access to the host.
unsafe extern "system" fn calculator_child(child: HWND, data: LPARAM) -> BOOL {
    if IsWindowVisible(child).as_bool() && IsWindowEnabled(child).as_bool() {
        if let Some((pid, created, app)) = identity(child, true) {
            if app == "calculatorapp.exe" {
                let found = &mut *(data.0 as *mut Vec<(u32, FILETIME, String)>);
                if !found.iter().any(|entry| entry.0 == pid) {
                    found.push((pid, created, app));
                }
            }
        }
    }
    BOOL(1)
}

unsafe fn target(hwnd: HWND) -> Option<Target> {
    if !IsWindowVisible(hwnd).as_bool()
        || IsIconic(hwnd).as_bool()
        || !IsWindowEnabled(hwnd).as_bool()
        || GetAncestor(hwnd, GA_ROOT) != hwnd
        || GetWindow(hwnd, GW_OWNER).is_ok()
    {
        return None;
    }
    let (owner, created, app) = identity(hwnd, false)?;
    let (pid, created, app) = if app == "applicationframehost.exe" {
        let mut found: Vec<(u32, FILETIME, String)> = Vec::new();
        let _ = EnumChildWindows(
            Some(hwnd),
            Some(calculator_child),
            LPARAM((&mut found as *mut Vec<_>) as isize),
        );
        if found.len() != 1 {
            return None;
        }
        found.pop()?
    } else {
        (owner, created, app)
    };
    if !matches!(
        app.as_str(),
        "notepad.exe"
            | "notepad++.exe"
            | "wordpad.exe"
            | "calculatorapp.exe"
            | "calculator.exe"
            | "calc.exe"
            | "desktop_fixture.exe"
    ) {
        return None;
    }
    let mut buf = [0u16; 256];
    let len = GetWindowTextW(hwnd, &mut buf);
    if !(1..255).contains(&len) {
        return None;
    }
    let title = String::from_utf16_lossy(&buf[..len as usize]);
    if sensitive(&title) {
        return None;
    }
    let hwnd = hwnd.0 as usize;
    let id = fingerprint((
        hwnd,
        owner,
        pid,
        created.dwHighDateTime,
        created.dwLowDateTime,
        &app,
        title.trim_start_matches(['*', '●', ' ']),
    ));
    Some(Target {
        id,
        hwnd,
        pid,
        app,
        title,
    })
}

unsafe extern "system" fn collect(hwnd: HWND, data: LPARAM) -> BOOL {
    if let Some(window) = target(hwnd) {
        let result = &mut *(data.0 as *mut Vec<Target>);
        result.push(window);
    }
    BOOL(1)
}

unsafe fn windows() -> Result<Vec<Target>, &'static str> {
    if !on_user_desktop() {
        return Err("DESKTOP_UNAVAILABLE");
    }
    let mut result: Vec<Target> = Vec::new();
    EnumWindows(
        Some(collect),
        LPARAM((&mut result as *mut Vec<Target>) as isize),
    )
    .map_err(|_| "WINDOW_LIST_UNAVAILABLE")?;
    Ok(result)
}

enum Pattern {
    Append(IUIAutomationValuePattern),
    Toggle(IUIAutomationTogglePattern),
    Invoke(IUIAutomationInvokePattern),
    Read,
}

unsafe fn control(
    el: &IUIAutomationElement,
    window: &Target,
    index: i32,
) -> Option<(Control, Pattern)> {
    if el.CurrentProcessId().ok()? as u32 != window.pid
        || !el.CurrentIsEnabled().ok()?.as_bool()
        || el.CurrentIsOffscreen().ok()?.as_bool()
        || el.CurrentIsPassword().ok()?.as_bool()
    {
        return None;
    }
    let ty = el.CurrentControlType().ok()?;
    let automation = el.CurrentAutomationId().ok()?.to_string();
    let name = el.CurrentName().ok()?.to_string();
    if sensitive(&name) || sensitive(&automation) {
        return None;
    }
    let calculator = window.app.starts_with("calc");
    let fixture = window.app == "desktop_fixture.exe";
    let mut label: String = name.chars().take(96).collect();
    let (kind, value, pattern) = if ty == UIA_EditControlTypeId || ty == UIA_DocumentControlTypeId {
        let p: IUIAutomationValuePattern = el.GetCurrentPatternAs(UIA_ValuePatternId).ok()?;
        let current = p.CurrentValue().ok()?.to_string();
        if sensitive(&current) || current.len() > 4096 {
            return None;
        }
        if label.is_empty() {
            label = "Text".to_owned();
        }
        if p.CurrentIsReadOnly().ok()?.as_bool() || calculator {
            ("read", current, Pattern::Read)
        } else {
            ("append", current, Pattern::Append(p))
        }
    } else if ty == UIA_CheckBoxControlTypeId && fixture {
        let p: IUIAutomationTogglePattern = el.GetCurrentPatternAs(UIA_TogglePatternId).ok()?;
        let state = p.CurrentToggleState().ok()?;
        let value = if state == ToggleState_On {
            "on"
        } else if state == ToggleState_Off {
            "off"
        } else {
            return None;
        };
        ("toggle", value.to_owned(), Pattern::Toggle(p))
    } else if calculator
        && ty == UIA_ButtonControlTypeId
        && [
            "num0Button",
            "num1Button",
            "num2Button",
            "num3Button",
            "num4Button",
            "num5Button",
            "num6Button",
            "num7Button",
            "num8Button",
            "num9Button",
            "plusButton",
            "minusButton",
            "multiplyButton",
            "divideButton",
            "equalButton",
            "decimalSeparatorButton",
            "clearButton",
            "backSpaceButton",
        ]
        .contains(&automation.as_str())
    {
        let p: IUIAutomationInvokePattern = el.GetCurrentPatternAs(UIA_InvokePatternId).ok()?;
        ("invoke", String::new(), Pattern::Invoke(p))
    } else if (calculator && automation == "CalculatorResults")
        || (fixture && ty == UIA_TextControlTypeId)
    {
        ("read", label.clone(), Pattern::Read)
    } else {
        return None;
    };
    let id = fingerprint((
        &window.id,
        index,
        &automation,
        ty.0,
        el.CurrentNativeWindowHandle().ok()?.0 as usize,
        kind,
    ));
    Some((
        Control {
            id,
            label,
            kind: kind.into(),
            value,
        },
        pattern,
    ))
}

unsafe fn execute(ui: &IUIAutomation, req: Request) -> Result<Value, &'static str> {
    if req.mode == "probe" {
        return if on_user_desktop() {
            Ok(json!({"ok":true}))
        } else {
            Err("DESKTOP_UNAVAILABLE")
        };
    }
    let all = windows()?;
    if req.mode == "windows" {
        return Ok(json!({"ok":true, "windows":all}));
    }
    let win = all
        .iter()
        .find(|w| Some(&w.id) == req.window.as_ref())
        .ok_or("WINDOW_CHANGED")?;
    let hwnd = HWND(win.hwnd as *mut _);
    let root = ui
        .ElementFromHandle(hwnd)
        .map_err(|_| "WINDOW_UNAVAILABLE")?;
    let condition = ui.CreateTrueCondition().map_err(|_| "UIA_UNAVAILABLE")?;
    let children = root
        .FindAll(TreeScope_Descendants, &condition)
        .map_err(|_| "WINDOW_UNAVAILABLE")?;
    let count = children.Length().map_err(|_| "WINDOW_UNAVAILABLE")?;
    if !(0..=1200).contains(&count) {
        return Err("WINDOW_TOO_LARGE");
    }
    let mut controls = Vec::new();
    let mut selected = None;
    for index in 0..count {
        let Ok(el) = children.GetElement(index) else {
            continue;
        };
        if let Some((c, p)) = control(&el, win, index) {
            if req.control.as_ref() == Some(&c) {
                selected = Some((el, index, p));
            }
            controls.push(c);
            if controls.len() == 64 {
                break;
            }
        }
    }
    if req.mode == "inspect" {
        return Ok(json!({"ok":true, "controls":controls}));
    }
    if req.mode != "act" {
        return Err("UNKNOWN_REQUEST");
    }
    let (el, index, pattern) = selected.ok_or("CONTROL_CHANGED")?;
    let expected = req.control.ok_or("CONTROL_REQUIRED")?;
    if !on_user_desktop()
        || target(hwnd).is_none_or(|again| again.id != win.id)
        || control(&el, win, index).is_none_or(|(actual, _)| actual != expected)
    {
        return Err("CONTROL_CHANGED");
    }
    let verified = match pattern {
        Pattern::Append(p) => {
            let text = req.text.ok_or("EMPTY_TEXT")?;
            if text.is_empty()
                || text.len() > 512
                || text.chars().any(char::is_control)
                || sensitive(&text)
                || expected.value.len() + text.len() > 4096
            {
                return Err("TEXT_NOT_ALLOWED");
            }
            let next = expected.value + &text;
            p.SetValue(&BSTR::from(next.as_str()))
                .map_err(|_| "APPEND_FAILED")?;
            p.CurrentValue().is_ok_and(|v| v.to_string() == next)
        }
        Pattern::Toggle(p) => {
            p.Toggle().map_err(|_| "TOGGLE_FAILED")?;
            p.CurrentToggleState()
                .is_ok_and(|v| (v == ToggleState_On) == (expected.value == "off"))
        }
        Pattern::Invoke(p) => {
            p.Invoke().map_err(|_| "INVOKE_FAILED")?;
            // Calculator is asynchronous. The client re-reads the result before reporting a change.
            false
        }
        Pattern::Read => return Err("READ_ONLY"),
    };
    Ok(json!({"ok":true, "verified":verified}))
}

pub fn handle(line: &str) -> Value {
    let Ok(request) = serde_json::from_str::<Request>(line) else {
        return json!({"ok":false, "error":"INVALID_REQUEST"});
    };
    unsafe {
        if CoInitializeEx(None, COINIT_MULTITHREADED).is_err() {
            return json!({"ok":false, "error":"UIA_UNAVAILABLE"});
        }
        let result = (|| {
            let ui: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
                .map_err(|_| "UIA_UNAVAILABLE")?;
            execute(&ui, request)
        })();
        CoUninitialize();
        result.unwrap_or_else(|e| json!({"ok":false,"error":e}))
    }
}
