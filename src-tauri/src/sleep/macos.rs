//! macOS power assertions via IOKit. `PreventUserIdleSystemSleep` keeps the
//! machine awake; `PreventUserIdleDisplaySleep` also keeps the screen on.
//! The assertion is released through its opaque id from any thread.

use core::ffi::c_void;

use objc2::rc::Retained;
use objc2_foundation::NSString;

use super::SleepMode;

type CFStringRef = *const c_void;
type AssertionId = u32;
type AssertionLevel = u32;

const ASSERTION_LEVEL_ON: AssertionLevel = 255;
const IO_RETURN_SUCCESS: i32 = 0;

#[link(name = "IOKit", kind = "framework")]
unsafe extern "C" {
    fn IOPMAssertionCreateWithName(
        assertion_type: CFStringRef,
        assertion_level: AssertionLevel,
        assertion_name: CFStringRef,
        assertion_id: *mut AssertionId,
    ) -> i32;
    fn IOPMAssertionRelease(assertion_id: AssertionId) -> i32;
}

pub(crate) fn acquire(mode: SleepMode) -> Result<AssertionId, String> {
    let type_name = match mode {
        SleepMode::System => "PreventUserIdleSystemSleep",
        SleepMode::Display => "PreventUserIdleDisplaySleep",
    };
    let assertion_type = NSString::from_str(type_name);
    let assertion_name = NSString::from_str("Transnap Keep Awake");

    let mut id: AssertionId = 0;
    let result = unsafe {
        IOPMAssertionCreateWithName(
            Retained::as_ptr(&assertion_type) as CFStringRef,
            ASSERTION_LEVEL_ON,
            Retained::as_ptr(&assertion_name) as CFStringRef,
            &mut id,
        )
    };

    if result == IO_RETURN_SUCCESS {
        Ok(id)
    } else {
        Err(format!("IOPMAssertion 创建失败，错误码 {result}"))
    }
}

pub(crate) fn release(id: AssertionId) {
    unsafe {
        IOPMAssertionRelease(id);
    }
}
