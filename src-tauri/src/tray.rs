use tauri::{
    AppHandle, Manager, WebviewUrl, WebviewWindowBuilder,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
};
#[cfg(target_os = "macos")]
use tauri::{LogicalPosition, TitleBarStyle};

const MAIN_WINDOW: &str = "main";

/// Show the settings window, recreating it if it was previously removed.
pub(crate) fn open_settings_window(app: &AppHandle) {
    // Bring the permanent accessory app to the front so the window can focus.
    #[cfg(target_os = "macos")]
    crate::activate_app_any_thread(app);

    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        return;
    }

    #[cfg_attr(target_os = "windows", allow(unused_mut))]
    let mut builder =
        WebviewWindowBuilder::new(app, MAIN_WINDOW, WebviewUrl::App("index.html".into()))
            .title("Transnap")
            .inner_size(860.0, 620.0)
            .min_inner_size(760.0, 560.0);

    // macOS keeps the glassy transparent settings window; Windows uses an
    // opaque surface because WebView2 cannot composite translucent windows
    // reliably (white flashes and blur-fallback artifacts).
    #[cfg(target_os = "macos")]
    {
        builder = builder.transparent(true);
    }
    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.transparent(false);
    }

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
    let pins_separator = PredefinedMenuItem::separator(app)?;
    // Neutral label: the item toggles visibility, so the text reads both ways.
    let toggle_pins_item =
        MenuItem::with_id(app, "toggle-pins", "显示/隐藏所有贴图", true, None::<&str>)?;
    // Escape hatch for click-through: a tray click is delivered even when every
    // pin window ignores cursor events.
    let release_through_item = MenuItem::with_id(
        app,
        "release-through",
        "取消所有贴图穿透",
        true,
        None::<&str>,
    )?;
    // Manual escape hatch for a pin dragged mostly off-screen, where its narrow
    // visible strip can fall outside WindowServer's mouse hit routing.
    let recover_item =
        MenuItem::with_id(app, "recover-pins", "恢复屏幕外贴图", true, None::<&str>)?;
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
            &pins_separator,
            &toggle_pins_item,
            &release_through_item,
            &recover_item,
            &tool_separator,
            &qr_item,
            &batch_item,
            &ocr_item,
            &settings_item,
            &separator,
            &quit_item,
        ],
    )?;

    // Left click opens this menu (the platform default); capture is started from
    // the explicit menu item rather than firing on every tray click.
    let mut builder = TrayIconBuilder::with_id("transnap-tray")
        .tooltip("Transnap")
        .menu(&menu)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "capture" => crate::start_capture(app),
            "shelf" => crate::open_shelf_window(app),
            "toggle-pins" => {
                // Toggle every pin window; the label is neutral so it stays valid
                // regardless of the resulting visibility.
                let _ = crate::pin::toggle_pins(app.clone());
            }
            "release-through" => crate::release_all_pin_through(app),
            "recover-pins" => {
                let _ = crate::pin::recover_offscreen_pins(app.clone());
            }
            "tool-qr" => crate::open_tools_window(app, "qr"),
            "tool-batch" => crate::open_tools_window(app, "batch"),
            "tool-ocr" => crate::open_tools_window(app, "ocr"),
            "settings" => open_settings_window(app),
            "quit" => crate::request_real_exit(app),
            _ => {}
        });

    // Monochrome template image: on macOS the system recolours it (black on a
    // light menu bar, white on a dark one) using only the alpha channel.
    let tray_icon = tauri::image::Image::new_owned(
        include_bytes!("../icons/tray-template.rgba").to_vec(),
        64,
        64,
    );
    builder = builder.icon_templated(tray_icon);

    builder.build(app)?;
    Ok(())
}
