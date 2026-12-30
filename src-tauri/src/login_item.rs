//! Login-item (launch at login) management for macOS.
//!
//! Uses the modern Service Management framework (`SMAppService`) to register a
//! LaunchAgent embedded in the app bundle. The agent plist lives inside the
//! signed bundle and passes `--autostart`, so a login launch stays hidden in
//! the tray. A one-time migration removes the legacy plist that the old
//! tauri-plugin-autostart wrote under `~/Library/LaunchAgents`.

use smappservice_rs::{AppService, ServiceStatus, ServiceType};

/// File name of the agent plist embedded at
/// `Contents/Library/LaunchAgents/` inside the app bundle.
const AGENT_PLIST_NAME: &str = "com.transnap.app.agent.plist";

fn service() -> AppService {
    AppService::new(ServiceType::Agent {
        plist_name: AGENT_PLIST_NAME,
    })
}

/// Register the embedded agent so the app launches at login.
#[tauri::command]
pub fn enable_login_item() -> Result<(), String> {
    service().register().map_err(|error| error.to_string())
}

/// Unregister the agent so the app no longer launches at login.
#[tauri::command]
pub fn disable_login_item() -> Result<(), String> {
    service().unregister().map_err(|error| error.to_string())
}

/// Whether the agent is registered and approved to run at login.
#[tauri::command]
pub fn login_item_is_enabled() -> bool {
    service().status() == ServiceStatus::Enabled
}

/// One-time migration away from the legacy LaunchAgent. The old
/// tauri-plugin-autostart (LaunchAgent mode) wrote `Transnap.plist` directly
/// into `~/Library/LaunchAgents`; the SMAppService agent embedded in the
/// bundle replaces it.
pub fn migrate_legacy_agent() {
    let Ok(home) = std::env::var("HOME") else {
        return;
    };
    let legacy = std::path::Path::new(&home)
        .join("Library")
        .join("LaunchAgents")
        .join("Transnap.plist");
    if legacy.exists() {
        let _ = std::fs::remove_file(&legacy);
    }
}
