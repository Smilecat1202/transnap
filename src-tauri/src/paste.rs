//! Plain-text paste: strip rich-text formatting from the clipboard, then
//! synthesize the standard paste shortcut so the cleaned text lands in the
//! currently focused application in one keystroke.

/// Sanitize the clipboard and paste it as plain text. When the clipboard does
/// not hold text (e.g. it holds an image), this is a silent no-op rather than
/// forcing a paste that would not make sense.
pub fn sanitize_and_paste() -> Result<(), String> {
    if !sanitize_clipboard()? {
        return Ok(());
    }
    synthesize_paste()
}

/// Read the clipboard's plain text and write it back, dropping any font,
/// colour or table styling. Returns `false` when there is no text to clean.
fn sanitize_clipboard() -> Result<bool, String> {
    let mut clipboard = arboard::Clipboard::new().map_err(|error| error.to_string())?;
    let Ok(text) = clipboard.get_text() else {
        return Ok(false);
    };
    clipboard
        .set_text(text)
        .map_err(|error| error.to_string())?;
    Ok(true)
}

#[cfg(target_os = "macos")]
fn synthesize_paste() -> Result<(), String> {
    // Virtual key code for the "V" key (kVK_ANSI_V).
    const VIRTUAL_KEY_V: u16 = 9;
    // kCGEventFlagMaskCommand.
    const FLAG_COMMAND: u64 = 1 << 20;
    // kCGHIDEventTap: post at the point where HID events enter the system.
    const HID_EVENT_TAP: u32 = 0;

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGEventCreateKeyboardEvent(
            source: *mut std::ffi::c_void,
            virtual_key: u16,
            key_down: bool,
        ) -> *mut std::ffi::c_void;
        fn CGEventSetFlags(event: *mut std::ffi::c_void, flags: u64);
        fn CGEventPost(tap: u32, event: *mut std::ffi::c_void);
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFRelease(cf: *const std::ffi::c_void);
    }

    // Explicitly set only the Command flag so a still-held physical modifier
    // from the triggering hotkey cannot leak into the synthesized paste.
    unsafe {
        for key_down in [true, false] {
            let event =
                CGEventCreateKeyboardEvent(std::ptr::null_mut(), VIRTUAL_KEY_V, key_down);
            if event.is_null() {
                return Err("无法创建按键事件".to_string());
            }
            CGEventSetFlags(event, FLAG_COMMAND);
            CGEventPost(HID_EVENT_TAP, event);
            CFRelease(event);
        }
    }
    Ok(())
}

#[cfg(windows)]
fn synthesize_paste() -> Result<(), String> {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, KEYBDINPUT, KEYEVENTF_KEYUP, VK_CONTROL, VK_V,
    };
    use windows::Win32::UI::WindowsAndMessaging::{INPUT, INPUT_0, INPUT_KEYBOARD};

    fn key_event(virtual_key: u16, key_up: bool) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: windows::Win32::UI::Input::KeyboardAndMouse::VK(virtual_key),
                    wScan: 0,
                    dwFlags: if key_up {
                        KEYEVENTF_KEYUP
                    } else {
                        Default::default()
                    },
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        }
    }

    // Ctrl down, V down, V up, Ctrl up.
    let inputs = [
        key_event(VK_CONTROL.0, false),
        key_event(VK_V.0, false),
        key_event(VK_V.0, true),
        key_event(VK_CONTROL.0, true),
    ];

    let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
    if sent == inputs.len() as i32 {
        Ok(())
    } else {
        Err("合成粘贴按键失败".to_string())
    }
}
