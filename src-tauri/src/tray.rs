use tauri::{
    AppHandle, Manager, WebviewUrl, WebviewWindowBuilder,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{TrayIconBuilder, TrayIconEvent},
};
#[cfg(target_os = "macos")]
use tauri::{LogicalPosition, TitleBarStyle};

const MAIN_WINDOW: &str = "main";

/// Show the settings window, recreating it if it was previously removed.
pub(crate) fn open_settings_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        return;
    }

    let mut builder =
        WebviewWindowBuilder::new(app, MAIN_WINDOW, WebviewUrl::App("index.html".into()))
            .title("Transnap")
            .inner_size(860.0, 620.0)
            .min_inner_size(760.0, 560.0)
            .transparent(true);

    // Keep the native traffic lights but let the HTML glass surface extend
    // under a transparent title bar (macOS only).
    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(LogicalPosition::new(18.0, 19.0));
    }

    let result = builder.build();

    if let Err(error) = result {
        eprintln!("[transnap] failed to recreate settings window: {error}");
    }
}

/// Build the system tray icon with the capture / settings / quit menu.
pub(crate) fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let capture_item = MenuItem::with_id(app, "capture", "立即截图", true, None::<&str>)?;
    let shelf_item = MenuItem::with_id(app, "shelf", "置物架", true, None::<&str>)?;
    let history_item = MenuItem::with_id(app, "history", "历史搜索", true, None::<&str>)?;
    let tool_separator = PredefinedMenuItem::separator(app)?;
    let qr_item = MenuItem::with_id(app, "tool-qr", "二维码", true, None::<&str>)?;
    let batch_item = MenuItem::with_id(app, "tool-batch", "图片批处理", true, None::<&str>)?;
    let ocr_item = MenuItem::with_id(app, "tool-ocr", "文字识别", true, None::<&str>)?;
    let settings_item = MenuItem::with_id(app, "settings", "设置", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &capture_item,
            &shelf_item,
            &history_item,
            &tool_separator,
            &qr_item,
            &batch_item,
            &ocr_item,
            &settings_item,
            &separator,
            &quit_item,
        ],
    )?;

    let mut builder = TrayIconBuilder::with_id("transnap-tray")
        .tooltip("Transnap")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "capture" => crate::start_capture(app),
            "shelf" => crate::open_shelf_window(app),
            "history" => crate::open_history_window(app),
            "tool-qr" => crate::open_tools_window(app, "qr"),
            "tool-batch" => crate::open_tools_window(app, "batch"),
            "tool-ocr" => crate::open_tools_window(app, "ocr"),
            "settings" => open_settings_window(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            // Left click starts a capture immediately; right click keeps the
            // platform-default context menu with settings and quit.
            if let TrayIconEvent::Click {
                button,
                button_state,
                ..
            } = event
            {
                let app = tray.app_handle();
                use tauri::tray::{MouseButton, MouseButtonState};
                if button == MouseButton::Left && button_state == MouseButtonState::Up {
                    crate::start_capture(app);
                }
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}
