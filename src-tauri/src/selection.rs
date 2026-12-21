//! Selection (hotkey) text capture.
//!
//! Unlike the screenshot path, this borrows the frontmost application's
//! selected text without an OCR round trip. It synthesises the standard copy
//! shortcut, reads the resulting text, and always restores the user's original
//! clipboard. On a non-sandboxed, Developer ID signed build (the way Transnap
//! ships) neither `CGEventPost` nor the clipboard APIs require Accessibility
//! permission, so this module introduces no new TCC prompt.

/// Fetch the text currently selected in the frontmost application.
///
/// Returns `Ok(None)` when nothing selectable is found (no selection, or the
/// selection holds non-text content such as files or images). A hard failure
/// (e.g. the copy shortcut cannot be synthesised) is returned as an error.
pub fn get_selected_text() -> Result<Option<String>, String> {
    // Suppress the clipboard watcher for the whole borrow/restore so the
    // intermediate selected text and the restored clipboard are never recorded
    // as duplicate shelf entries (G91).
    let _suppress = crate::clipboard_watch::SelectionSuppress::engage();

    #[cfg(target_os = "macos")]
    {
        macos::get_selected_text()
    }
    #[cfg(windows)]
    {
        windows::get_selected_text()
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        Err("当前平台暂不支持划词取词".to_string())
    }
}

// ---------------------------------------------------------------------------
// macOS: native NSPasteboard full backup + CoreAudio alert mute + CGEvent copy
// ---------------------------------------------------------------------------

#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::c_void;
    use std::thread;
    use std::time::{Duration, Instant};

    use objc2::rc::Retained;
    use objc2::runtime::ProtocolObject;
    use objc2_app_kit::{
        NSPasteboard, NSPasteboardItem, NSPasteboardTypeString, NSPasteboardWriting,
    };
    use objc2_foundation::{NSArray, NSData, NSString};

    /// Maximum time to wait for the target application to service the copy.
    const COPY_TIMEOUT: Duration = Duration::from_millis(400);
    /// Poll interval while waiting for the pasteboard change count to advance.
    const POLL_INTERVAL: Duration = Duration::from_millis(25);

    /// One `(type UTI, data)` pair inside a pasteboard item.
    struct BackupEntry {
        type_uti: String,
        data: Vec<u8>,
    }

    /// A faithful snapshot of every pasteboard item with all of its types, so
    /// restoration keeps rich content (RTF/HTML/multiple representations)
    /// instead of flattening it to plain text.
    struct PasteboardBackup {
        items: Vec<Vec<BackupEntry>>,
    }

    fn backup_clipboard() -> Result<PasteboardBackup, String> {
        let pasteboard = NSPasteboard::generalPasteboard();
        let mut items = Vec::new();
        if let Some(pasteboard_items) = pasteboard.pasteboardItems() {
            for item in pasteboard_items.iter() {
                let mut entries = Vec::new();
                for type_uti in item.types().iter() {
                    if let Some(data) = item.dataForType(&type_uti) {
                        entries.push(BackupEntry {
                            type_uti: type_uti.to_string(),
                            data: data.to_vec(),
                        });
                    }
                }
                items.push(entries);
            }
        }
        Ok(PasteboardBackup { items })
    }

    fn restore_clipboard(backup: &PasteboardBackup) -> Result<(), String> {
        let pasteboard = NSPasteboard::generalPasteboard();
        pasteboard.clearContents();

        let mut new_items: Vec<Retained<NSPasteboardItem>> = Vec::new();
        for entries in &backup.items {
            let item = NSPasteboardItem::new();
            for entry in entries {
                let type_uti = NSString::from_str(&entry.type_uti);
                let data = NSData::with_bytes(&entry.data);
                item.setData_forType(&data, &type_uti);
            }
            new_items.push(item);
        }

        let objects: Vec<Retained<ProtocolObject<dyn NSPasteboardWriting>>> = new_items
            .into_iter()
            .map(ProtocolObject::from_retained)
            .collect();
        let array = NSArray::from_retained_slice(&objects);
        pasteboard.writeObjects(&array);
        Ok(())
    }

    /// RAII guard that silences the system alert volume while copy is
    /// synthesised (a copy with no selection otherwise plays the beep) and
    /// restores the original volume on drop, including on early returns.
    struct AlertMute {
        device: AudioObjectID,
        original: f32,
    }

    impl AlertMute {
        fn engage() -> Option<Self> {
            let device = default_output_device()?;
            let original = alert_volume(device)?;
            set_alert_volume(device, 0.0).then_some(Self { device, original })
        }
    }

    impl Drop for AlertMute {
        fn drop(&mut self) {
            set_alert_volume(self.device, self.original);
        }
    }

    type AudioObjectID = u32;

    #[repr(C)]
    struct AudioObjectPropertyAddress {
        selector: u32,
        scope: u32,
        element: u32,
    }

    const AUDIO_OBJECT_SYSTEM: AudioObjectID = 1;

    fn fourcc(bytes: &[u8; 4]) -> u32 {
        ((bytes[0] as u32) << 24)
            | ((bytes[1] as u32) << 16)
            | ((bytes[2] as u32) << 8)
            | bytes[3] as u32
    }

    #[link(name = "CoreAudio", kind = "framework")]
    unsafe extern "C" {
        fn AudioObjectGetPropertyData(
            object: AudioObjectID,
            address: *const AudioObjectPropertyAddress,
            qualifier_size: u32,
            qualifier: *const c_void,
            data_size: *mut u32,
            data: *mut c_void,
        ) -> i32;
        fn AudioObjectSetPropertyData(
            object: AudioObjectID,
            address: *const AudioObjectPropertyAddress,
            qualifier_size: u32,
            qualifier: *const c_void,
            data_size: u32,
            data: *const c_void,
        ) -> i32;
    }

    fn global_address(selector: u32) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress {
            selector,
            scope: fourcc(b"glob"),
            element: 0,
        }
    }

    fn default_output_device() -> Option<AudioObjectID> {
        let address = global_address(fourcc(b"dOut"));
        let mut device: AudioObjectID = 0;
        let mut size = std::mem::size_of::<AudioObjectID>() as u32;
        let status = unsafe {
            AudioObjectGetPropertyData(
                AUDIO_OBJECT_SYSTEM,
                &address,
                0,
                std::ptr::null(),
                &mut size,
                &mut device as *mut _ as *mut c_void,
            )
        };
        (status == 0 && device != 0).then_some(device)
    }

    fn alert_volume(device: AudioObjectID) -> Option<f32> {
        let address = global_address(fourcc(b"aVol"));
        let mut volume: f32 = 0.0;
        let mut size = std::mem::size_of::<f32>() as u32;
        let status = unsafe {
            AudioObjectGetPropertyData(
                device,
                &address,
                0,
                std::ptr::null(),
                &mut size,
                &mut volume as *mut _ as *mut c_void,
            )
        };
        (status == 0).then_some(volume)
    }

    fn set_alert_volume(device: AudioObjectID, volume: f32) -> bool {
        let address = global_address(fourcc(b"aVol"));
        let status = unsafe {
            AudioObjectSetPropertyData(
                device,
                &address,
                0,
                std::ptr::null(),
                std::mem::size_of::<f32>() as u32,
                &volume as *const f32 as *const c_void,
            )
        };
        status == 0
    }

    /// Virtual key code for the "C" key (kVK_ANSI_C).
    const VIRTUAL_KEY_C: u16 = 8;
    /// Virtual key code for the Command key (kVK_Command).
    const VIRTUAL_KEY_COMMAND: u16 = 55;
    /// kCGEventFlagMaskShift / Control / Alternate / Command.
    const FLAG_SHIFT: u64 = 1 << 17;
    const FLAG_CONTROL: u64 = 1 << 18;
    const FLAG_ALTERNATE: u64 = 1 << 19;
    const FLAG_COMMAND: u64 = 1 << 20;
    /// kCGHIDEventTap.
    const HID_EVENT_TAP: u32 = 0;
    /// kCGEventSourceStateHIDSystemState — live physical modifier state.
    const HID_SYSTEM_STATE: u32 = 1;
    /// How long to wait for the trigger shortcut's modifier keys to come up
    /// before synthesising the copy.
    const MODIFIER_RELEASE_TIMEOUT: Duration = Duration::from_millis(300);

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGEventCreateKeyboardEvent(
            source: *mut c_void,
            virtual_key: u16,
            key_down: bool,
        ) -> *mut c_void;
        fn CGEventSetFlags(event: *mut c_void, flags: u64);
        fn CGEventPost(tap: u32, event: *mut c_void);
        fn CGEventSourceFlagsState(state_id: u32) -> u64;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFRelease(cf: *const c_void);
    }

    /// Post a single key event with an explicit modifier flag set.
    fn post_key(virtual_key: u16, key_down: bool, flags: u64) -> Result<(), String> {
        unsafe {
            let event =
                CGEventCreateKeyboardEvent(std::ptr::null_mut(), virtual_key, key_down);
            if event.is_null() {
                return Err("无法创建复制按键事件".to_string());
            }
            CGEventSetFlags(event, flags);
            CGEventPost(HID_EVENT_TAP, event);
            CFRelease(event);
        }
        Ok(())
    }

    /// Whether any physical modifier key is currently held down.
    fn physical_modifiers_down() -> bool {
        let flags = unsafe { CGEventSourceFlagsState(HID_SYSTEM_STATE) };
        let mask = FLAG_SHIFT | FLAG_CONTROL | FLAG_ALTERNATE | FLAG_COMMAND;
        flags & mask != 0
    }

    /// Block until the trigger shortcut's modifier keys are released. The
    /// default accelerator is Cmd+Alt+T; if the copy fires while Alt is still
    /// held, the target sees Cmd+Alt+C instead of Cmd+C and never copies.
    fn wait_for_modifier_release() {
        let deadline = Instant::now() + MODIFIER_RELEASE_TIMEOUT;
        while Instant::now() < deadline && physical_modifiers_down() {
            thread::sleep(Duration::from_millis(10));
        }
    }

    /// Send a complete, unambiguous Cmd+C chord (Command down, C down/up,
    /// Command up) so the target application always reads it as copy.
    fn synthesize_copy() -> Result<(), String> {
        wait_for_modifier_release();

        post_key(VIRTUAL_KEY_COMMAND, true, FLAG_COMMAND)?;
        thread::sleep(Duration::from_millis(10));
        post_key(VIRTUAL_KEY_C, true, FLAG_COMMAND)?;
        thread::sleep(Duration::from_millis(10));
        post_key(VIRTUAL_KEY_C, false, FLAG_COMMAND)?;
        thread::sleep(Duration::from_millis(10));
        post_key(VIRTUAL_KEY_COMMAND, false, 0)?;
        Ok(())
    }

    pub fn get_selected_text() -> Result<Option<String>, String> {
        let pasteboard = NSPasteboard::generalPasteboard();
        let change_count_before = pasteboard.changeCount();
        let backup = backup_clipboard()?;

        // Mute before the copy so a no-selection beep never reaches the user.
        let mute = AlertMute::engage();
        synthesize_copy()?;

        let started_at = Instant::now();
        let mut selected: Option<String> = None;
        loop {
            if pasteboard.changeCount() != change_count_before
                && let Some(string) =
                    pasteboard.stringForType(unsafe { NSPasteboardTypeString })
            {
                let text = string.to_string();
                if !text.is_empty() {
                    selected = Some(text);
                    break;
                }
            }
            if started_at.elapsed() >= COPY_TIMEOUT {
                break;
            }
            thread::sleep(POLL_INTERVAL);
        }

        restore_clipboard(&backup)?;
        drop(mute);
        Ok(selected)
    }
}

// ---------------------------------------------------------------------------
// Windows: SendInput copy with arboard text backup.
//
// The current build restores plain text. Full rich-format (RTF/HTML) backup via
// the Win32 clipboard DataExchange APIs is deferred to the Windows real-device
// pass; the selection flow itself is fully functional here.
// ---------------------------------------------------------------------------

#[cfg(windows)]
mod windows {
    use std::thread;
    use std::time::{Duration, Instant};

    use arboard::Clipboard;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        KEYBDINPUT, KEYEVENTF_KEYUP, SendInput, VK_CONTROL, VK_C,
    };
    use windows::Win32::UI::WindowsAndMessaging::{INPUT, INPUT_0, INPUT_KEYBOARD};

    const COPY_TIMEOUT: Duration = Duration::from_millis(400);
    const POLL_INTERVAL: Duration = Duration::from_millis(25);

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

    fn synthesize_copy() -> Result<(), String> {
        let inputs = [
            key_event(VK_CONTROL.0, false),
            key_event(VK_C.0, false),
            key_event(VK_C.0, true),
            key_event(VK_CONTROL.0, true),
        ];
        let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
        (sent == inputs.len() as i32).then_some(()).ok_or_else(|| "合成复制按键失败".to_string())
    }

    pub fn get_selected_text() -> Result<Option<String>, String> {
        let mut clipboard = Clipboard::new().map_err(|error| error.to_string())?;
        let before = clipboard.get_text().unwrap_or_default();

        synthesize_copy()?;

        let started_at = Instant::now();
        let mut selected: Option<String> = None;
        loop {
            if let Ok(text) = clipboard.get_text()
                && text != before
                && !text.is_empty()
            {
                selected = Some(text);
                break;
            }
            if started_at.elapsed() >= COPY_TIMEOUT {
                break;
            }
            thread::sleep(POLL_INTERVAL);
        }

        // Best-effort restoration of the original plain text.
        if !before.is_empty() {
            let _ = clipboard.set_text(before);
        }
        Ok(selected)
    }
}
