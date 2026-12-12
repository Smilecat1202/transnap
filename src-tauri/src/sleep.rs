//! Sleep prevention (a "caffeine" tool). A single global session holds the
//! platform power guard; an optional timer releases it automatically. All
//! state is in-memory — a reboot naturally clears every assertion.

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;

use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SleepMode {
    System,
    Display,
}

enum PlatformGuard {
    #[cfg(target_os = "macos")]
    Macos(u32),
    #[cfg(target_os = "windows")]
    Windows(windows::PowerController),
}

impl PlatformGuard {
    fn acquire(mode: SleepMode) -> Result<Self, String> {
        #[cfg(target_os = "macos")]
        {
            Ok(Self::Macos(macos::acquire(mode)?))
        }
        #[cfg(target_os = "windows")]
        {
            let controller = windows::PowerController::new();
            controller.acquire(mode);
            Ok(Self::Windows(controller))
        }
    }

    fn release(self) {
        #[cfg(target_os = "macos")]
        match self {
            Self::Macos(id) => macos::release(id),
        }
        #[cfg(target_os = "windows")]
        match self {
            Self::Windows(controller) => controller.release(),
        }
    }
}

struct Session {
    token: u64,
    mode: SleepMode,
    guard: PlatformGuard,
    expires_at: Option<u64>,
}

static SESSION: Mutex<Option<Session>> = Mutex::new(None);
static NEXT_TOKEN: AtomicU64 = AtomicU64::new(1);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SleepStatus {
    active: bool,
    mode: String,
    expires_at: Option<u64>,
    now: u64,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn status_locked(session: &Option<Session>) -> SleepStatus {
    match session {
        Some(current) => SleepStatus {
            active: true,
            mode: match current.mode {
                SleepMode::Display => "display",
                SleepMode::System => "system",
            }
            .to_string(),
            expires_at: current.expires_at,
            now: now_ms(),
        },
        None => SleepStatus {
            active: false,
            mode: "system".to_string(),
            expires_at: None,
            now: now_ms(),
        },
    }
}

fn parse_mode(mode: &str) -> SleepMode {
    match mode {
        "display" => SleepMode::Display,
        _ => SleepMode::System,
    }
}

/// Begin preventing sleep. `duration_minutes` of 0/None means indefinitely.
#[tauri::command]
pub fn prevent_sleep(mode: String, duration_minutes: Option<u64>) -> Result<SleepStatus, String> {
    let mode = parse_mode(&mode);
    let mut guard = SESSION.lock().map_err(|error| error.to_string())?;

    if let Some(previous) = guard.take() {
        previous.guard.release();
    }

    let platform_guard = PlatformGuard::acquire(mode)?;
    let token = NEXT_TOKEN.fetch_add(1, Ordering::SeqCst);
    let expires_at = duration_minutes
        .filter(|minutes| *minutes > 0)
        .map(|minutes| now_ms().saturating_add(minutes * 60_000));

    *guard = Some(Session {
        token,
        mode,
        guard: platform_guard,
        expires_at,
    });

    if let Some(expires) = expires_at {
        let wait = expires.saturating_sub(now_ms());
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(wait));
            if let Ok(mut current) = SESSION.lock() {
                let matches = current
                    .as_ref()
                    .is_some_and(|session| session.token == token);
                if matches && let Some(session) = current.take() {
                    session.guard.release();
                }
            }
        });
    }

    Ok(status_locked(&guard))
}

/// Stop preventing sleep and release the assertion immediately.
#[tauri::command]
pub fn allow_sleep() -> Result<SleepStatus, String> {
    let mut guard = SESSION.lock().map_err(|error| error.to_string())?;
    if let Some(session) = guard.take() {
        session.guard.release();
    }
    Ok(status_locked(&guard))
}

#[tauri::command]
pub fn sleep_status() -> SleepStatus {
    match SESSION.lock() {
        Ok(guard) => status_locked(&guard),
        Err(_) => SleepStatus {
            active: false,
            mode: "system".to_string(),
            expires_at: None,
            now: now_ms(),
        },
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn acquire_and_release_both_modes() {
        for mode in [SleepMode::System, SleepMode::Display] {
            let guard = PlatformGuard::acquire(mode).expect("acquire should succeed");
            guard.release();
        }
    }

    #[test]
    fn parse_mode_defaults_to_system() {
        assert_eq!(parse_mode("display"), SleepMode::Display);
        assert_eq!(parse_mode("system"), SleepMode::System);
        assert_eq!(parse_mode("anything-else"), SleepMode::System);
    }

    #[test]
    fn inactive_status_shape() {
        let status = status_locked(&None);
        assert!(!status.active);
        assert_eq!(status.expires_at, None);
        assert!(status.now > 0);
    }
}
