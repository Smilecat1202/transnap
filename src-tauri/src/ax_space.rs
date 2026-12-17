//! Current-Space window filtering through the Accessibility hit-test API.
//!
//! `CGWindowListCopyWindowInfo` mixes windows from every Space, so a plain
//! geometry hit can pick a full-screen window living in another Space. The
//! Accessibility API's `AXUIElementCopyElementAtPosition` returns the real
//! frontmost element at a point **in the current Space**. We probe each
//! candidate window once, before the capture overlay is shown (so the overlay
//! itself can never intercept the hit), and keep only windows whose probed
//! frontmost window is their own.
#![cfg(target_os = "macos")]

use std::ffi::{c_char, c_void};
use std::ptr;

type CFTypeRef = *const c_void;
type AXUIElementRef = *const c_void;
type CFStringRef = *const c_void;
type CFAllocatorRef = *const c_void;

unsafe extern "C" {
    fn AXUIElementCreateSystemWide() -> AXUIElementRef;
    fn AXUIElementCopyElementAtPosition(
        app: AXUIElementRef,
        x: f32,
        y: f32,
        value: *mut AXUIElementRef,
    ) -> i32;
    fn AXUIElementCopyAttributeValue(
        element: AXUIElementRef,
        attribute: CFStringRef,
        value: *mut CFTypeRef,
    ) -> i32;
    fn AXUIElementGetPid(element: AXUIElementRef, pid: *mut i32) -> i32;
    fn CFRelease(cf: CFTypeRef);
    fn CFRetain(cf: CFTypeRef) -> CFTypeRef;
    fn CFEqual(a: CFTypeRef, b: CFTypeRef) -> u8;
    fn CFStringCreateWithCString(
        allocator: CFAllocatorRef,
        cstr: *const c_char,
        encoding: u32,
    ) -> CFStringRef;
}

const UTF8: u32 = 0x0800_0100;

/// Owned CoreFoundation object; released on drop.
struct AX(CFTypeRef);

impl Drop for AX {
    fn drop(&mut self) {
        unsafe { CFRelease(self.0) }
    }
}

impl AX {
    fn element(&self) -> AXUIElementRef {
        self.0 as AXUIElementRef
    }
}

fn cf_string(text: &str) -> AX {
    let c = std::ffi::CString::new(text).expect("cstring has no interior nul");
    let r = unsafe { CFStringCreateWithCString(ptr::null(), c.as_ptr(), UTF8) };
    AX(r)
}

fn attribute(element: AXUIElementRef, attr: CFStringRef) -> Option<AX> {
    let mut value: CFTypeRef = ptr::null();
    let result = unsafe { AXUIElementCopyAttributeValue(element, attr, &mut value) };
    if result == 0 && !value.is_null() {
        Some(AX(value))
    } else {
        None
    }
}

/// Walk from a hit-test leaf up to its enclosing window.
fn resolve_window(leaf: AXUIElementRef) -> Option<AX> {
    if let Some(win) = attribute(leaf, cf_string("AXWindow").element()) {
        return Some(win);
    }
    let role_attr = cf_string("AXRole");
    let parent_attr = cf_string("AXParent");
    let window_role = cf_string("AXWindow");
    let mut current = AX(unsafe { CFRetain(leaf) });
    for _ in 0..16 {
        if let Some(role) = attribute(current.element(), role_attr.element())
            && unsafe { CFEqual(role.0, window_role.0) } != 0
        {
            return Some(current);
        }
        current = attribute(current.element(), parent_attr.element())?;
    }
    None
}

/// Return the pid of the frontmost window at a global y-down (top-left origin)
/// point, or `None` when the point does not resolve to an application window.
/// `AXUIElementCopyElementAtPosition` uses the same y-down space on macOS.
///
/// This must not be called on a point inside one of our own windows: an
/// in-process self hit-test returns kAXErrorNotImplemented (-25208). The caller
/// therefore probes only points exposed outside our own windows.
pub(crate) fn pid_at_cg_point(x: f32, y: f32) -> Option<i32> {
    let system = AX(unsafe { AXUIElementCreateSystemWide() });
    let mut leaf_ref: AXUIElementRef = ptr::null();
    let result = unsafe { AXUIElementCopyElementAtPosition(system.element(), x, y, &mut leaf_ref) };
    if result != 0 || leaf_ref.is_null() {
        return None;
    }
    let leaf = AX(leaf_ref);
    let window = resolve_window(leaf.element())?;
    let mut pid = 0;
    let result = unsafe { AXUIElementGetPid(window.element(), &mut pid) };
    if result == 0 { Some(pid) } else { None }
}
