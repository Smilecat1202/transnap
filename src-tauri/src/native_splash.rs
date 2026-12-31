//! 纯 Win32 原生启动窗（仅 Windows）。
//!
//! WebView2 冷启动（拉起内核进程、创建用户数据目录、杀毒软件实时扫描）在
//! 弱性能机器上约 10 秒，这期间它无法渲染任何网页，所以内联 HTML splash
//! 同样显示不出来。本模块用一个不依赖 WebView2 的轻量 Win32 窗口，在
//! WebView2 初始化期间就显示品牌 logo 和旋转 loading，主窗口准备好后再关闭。
//!
//! 窗口运行在独立线程并自带消息循环，因此主线程被 WebView2 初始化占用时，
//! 这里的动画依然流畅。

use std::sync::Mutex;

use windows::core::PCWSTR;
use windows::Win32::Foundation::{COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    self, AlphaBlend, BeginPaint, CreateCompatibleDC, CreateDIBSection, CreateFontW,
    CreateSolidBrush, DIB_RGB_COLORS, DeleteDC, DeleteObject, DrawTextW, EndPaint, FillRect,
    GetDC, GetDeviceCaps, HBITMAP, HBRUSH, HGDIOBJ, LOGPIXELSX, PAINTSTRUCT, ReleaseDC,
    SelectObject, SetBkMode, SetTextColor, TRANSPARENT, BLENDFUNCTION, AC_SRC_ALPHA, AC_SRC_OVER,
};
use windows::Win32::Graphics::Imaging::{
    CLSID_WICImagingFactory, GUID_WICPixelFormat32bppPBGRA, IWICBitmapScaler, IWICFormatConverter,
    IWICImagingFactory, WICBitmapDitherTypeNone, WICBitmapInterpolationModeFant,
    WICBitmapPaletteTypeCustom, WICDecodeMetadataCacheOnLoad,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_APARTMENTTHREADED,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::HiDpi::{
    GetDpiForSystem, SetProcessDpiAwareness, SetProcessDpiAwarenessContext,
    DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
    PROCESS_PER_MONITOR_DPI_AWARE,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW, GetSystemMetrics,
    GetWindowLongPtrW, GWLP_USERDATA, LoadCursorW, MSG, PostMessageW, PostQuitMessage,
    RegisterClassW, SetProcessDPIAware, SetTimer, SetWindowLongPtrW, SM_CXSCREEN, SM_CYSCREEN,
    WNDCLASSW, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP, WS_VISIBLE, WM_CLOSE, WM_DESTROY,
    WM_ERASEBKGND, WM_PAINT, WM_TIMER, CS_HREDRAW, CS_VREDRAW, IDC_ARROW,
};

const LOGO_BYTES: &[u8] = include_bytes!("../../public/logo.png");

// 逻辑尺寸（96 DPI 下的像素），实际按系统 DPI 等比缩放。
const WIN_W_LOGICAL: i32 = 340;
const WIN_H_LOGICAL: i32 = 280;
const LOGO_SIZE_LOGICAL: i32 = 72;

const TIMER_ID: usize = 1;
const ANIM_INTERVAL_MS: u32 = 16;
const FORCE_CLOSE_MS: u64 = 30_000;

// Store the raw handle as isize because HWND wraps a raw pointer and is not
// Send/Sync, which a static Mutex would require.
static SPLASH_HWND: Mutex<Option<isize>> = Mutex::new(None);

// Signals that the splash thread has torn its window down. close() waits on this
// so the native window is guaranteed gone before the main window is shown, which
// prevents the two loading surfaces from ever being on screen together.
struct SplashLifecycle {
    destroyed: std::sync::Mutex<bool>,
    cond: std::sync::Condvar,
}
static SPLASH_LIFECYCLE: std::sync::LazyLock<SplashLifecycle> =
    std::sync::LazyLock::new(|| SplashLifecycle {
        destroyed: std::sync::Mutex::new(false),
        cond: std::sync::Condvar::new(),
    });

struct SplashContext {
    logo: HBITMAP,
    logo_size: i32,
    scale: f32,
    win_w: i32,
    win_h: i32,
    angle: f32,
}

/// 显示原生启动窗。幂等：已经在显示时再次调用不会重复创建。
/// 是否静默启动（登录项 `--autostart`）由调用方判断，静默时不调用本函数。
pub fn show() {
    if SPLASH_HWND.lock().unwrap().is_some() {
        return;
    }
    std::thread::Builder::new()
        .name("transnap-native-splash".into())
        .spawn(|| {
            if let Err(error) = run_splash() {
                eprintln!("[transnap] native splash failed: {error}");
            }
        })
        .expect("failed to spawn native splash thread");
}

/// 关闭原生启动窗。窗口销毁有线程亲和性，这里用 PostMessage 交给 splash
/// 线程自己处理，而不是从别的线程直接 DestroyWindow。随后阻塞等待 splash
/// 线程确认销毁（带超时兜底），保证返回时窗口已消失，不会与主窗口同时出现。
pub fn close() {
    let raw = SPLASH_HWND.lock().unwrap().take();
    let Some(raw) = raw else {
        return;
    };
    unsafe {
        let hwnd = HWND(raw as *mut core::ffi::c_void);
        let _ = PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0));
    }
    let done = SPLASH_LIFECYCLE.destroyed.lock().unwrap();
    let _ = SPLASH_LIFECYCLE
        .cond
        .wait_timeout(done, std::time::Duration::from_millis(800));
}

/// 让当前进程进入 DPI 感知状态，按系统支持程度逐级回退。
/// 必须在读取任何 DPI / 创建窗口之前调用。
fn become_dpi_aware() {
    unsafe {
        // Windows 10 1607+：Per-Monitor V2，失败则回退 V1。
        if SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2).is_ok() {
            return;
        }
        if SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE).is_ok() {
            return;
        }
        // Windows 8.1：shcore 的 Per-Monitor。
        if SetProcessDpiAwareness(PROCESS_PER_MONITOR_DPI_AWARE).is_ok() {
            return;
        }
        // 更老系统：系统级 DPI 感知。
        let _ = SetProcessDPIAware();
    }
}

/// 读取真实系统 DPI。优先用不依赖 DC 的 GetDpiForSystem，回退到 GetDeviceCaps。
fn real_system_dpi() -> u32 {
    unsafe {
        let dpi = GetDpiForSystem();
        if dpi > 0 {
            return dpi;
        }
        let dc = GetDC(None);
        let dpi = GetDeviceCaps(Some(dc), LOGPIXELSX);
        ReleaseDC(None, dc);
        dpi as u32
    }
}

fn run_splash() -> windows::core::Result<()> {
    unsafe {
        // A new splash thread takes over the lifecycle; reset the completion flag
        // so a later close() waits for this instance rather than seeing a stale one.
        *SPLASH_LIFECYCLE.destroyed.lock().unwrap() = false;

        // STA：WIC 与窗口消息都在本线程内使用。
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;

        // 本窗口在 Tauri/tao 建立 DPI 感知之前就创建，而 exe 的内嵌清单没有
        // 声明 dpiAware。若不先让进程 DPI 感知，GetDeviceCaps 在 DPI 虚拟化下
        // 恒返回 96，窗口会按 100% 创建；随后 tao 把进程切成 PerMonitorV2，
        // 高 DPI 屏上这个窗口就显得过小、内容像被压缩。这里先主动建立 DPI
        // 感知（tao 之后再设置会因已感知而安全失败，不冲突），再读取真实 DPI。
        become_dpi_aware();

        let dpi = real_system_dpi();
        let scale = if dpi <= 0 { 1.0 } else { dpi as f32 / 96.0 };

        let win_w = (WIN_W_LOGICAL as f32 * scale).round() as i32;
        let win_h = (WIN_H_LOGICAL as f32 * scale).round() as i32;
        let logo_size = (LOGO_SIZE_LOGICAL as f32 * scale).round() as i32;

        let logo = load_logo_bitmap(logo_size)?;

        let hinstance = HINSTANCE(GetModuleHandleW(None)?.0);

        let class_name: PCWSTR = windows::core::w!("TransnapSplashClass");
        let window_class = WNDCLASSW {
            style: CS_HREDRAW | CS_VREDRAW,
            lpfnWndProc: Some(wndproc),
            hInstance: hinstance,
            hCursor: LoadCursorW(None, IDC_ARROW)?,
            // 背景在 WM_PAINT 自己绘制，这里不交给系统画刷。
            hbrBackground: HBRUSH(std::ptr::null_mut()),
            lpszClassName: class_name,
            ..Default::default()
        };
        RegisterClassW(&window_class);

        let screen_w = GetSystemMetrics(SM_CXSCREEN);
        let screen_h = GetSystemMetrics(SM_CYSCREEN);
        let x = (screen_w - win_w) / 2;
        let y = (screen_h - win_h) / 2;

        let hwnd = CreateWindowExW(
            WS_EX_TOPMOST | WS_EX_TOOLWINDOW,
            class_name,
            windows::core::w!("Transnap"),
            WS_POPUP | WS_VISIBLE,
            x,
            y,
            win_w,
            win_h,
            None,
            None,
            Some(hinstance),
            None,
        )?;

        *SPLASH_HWND.lock().unwrap() = Some(hwnd.0 as isize);

        let context = Box::new(SplashContext {
            logo,
            logo_size,
            scale,
            win_w,
            win_h,
            angle: 0.0,
        });
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, Box::into_raw(context) as isize);

        SetTimer(Some(hwnd), TIMER_ID, ANIM_INTERVAL_MS, None);

        // 兜底：无论主流程是否调用 close，到点强制关闭，避免永久卡住。
        std::thread::spawn(|| {
            std::thread::sleep(std::time::Duration::from_millis(FORCE_CLOSE_MS));
            if SPLASH_HWND.lock().unwrap().is_some() {
                close();
            }
        });

        let mut msg = MSG::default();
        loop {
            let result = GetMessageW(&mut msg, None, 0, 0);
            // 0 = WM_QUIT，-1 = 出错，二者都结束循环。
            if result.0 == 0 || result.0 == -1 {
                break;
            }
            let _ = windows::Win32::UI::WindowsAndMessaging::TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }

        // 回收 context 与 logo 位图。
        let raw = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut SplashContext;
        if !raw.is_null() {
            let context = Box::from_raw(raw);
            let _ = DeleteObject(HGDIOBJ(context.logo.0));
        }
        let mut guard = SPLASH_HWND.lock().unwrap();
        if *guard == Some(hwnd.0 as isize) {
            *guard = None;
        }
        drop(guard);

        // Tell any waiting close() that the window is fully destroyed.
        *SPLASH_LIFECYCLE.destroyed.lock().unwrap() = true;
        SPLASH_LIFECYCLE.cond.notify_all();
    }
    Ok(())
}

/// 解码内嵌的 PNG，转成 32bppPBGRA 并缩放到目标物理尺寸，返回 top-down DIB。
fn load_logo_bitmap(target_size: i32) -> windows::core::Result<HBITMAP> {
    unsafe {
        let factory: IWICImagingFactory =
            CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_ALL)?;

        let stream = factory.CreateStream()?;
        stream.InitializeFromMemory(LOGO_BYTES)?;

        let decoder = factory.CreateDecoderFromStream(
            &stream,
            std::ptr::null(),
            WICDecodeMetadataCacheOnLoad,
        )?;
        let frame = decoder.GetFrame(0)?;

        // 统一转 32bppPBGRA，带 alpha 且字节序与 DIB 一致。
        let converter: IWICFormatConverter = factory.CreateFormatConverter()?;
        converter.Initialize(
            &frame,
            &GUID_WICPixelFormat32bppPBGRA,
            WICBitmapDitherTypeNone,
            None,
            0.0,
            WICBitmapPaletteTypeCustom,
        )?;

        // 缩放到目标物理尺寸。
        let scaler: IWICBitmapScaler = factory.CreateBitmapScaler()?;
        scaler.Initialize(
            &converter,
            target_size as u32,
            target_size as u32,
            WICBitmapInterpolationModeFant,
        )?;

        let mut width = 0u32;
        let mut height = 0u32;
        scaler.GetSize(&mut width, &mut height)?;
        let stride = width * 4;

        // 32bpp top-down DIB（负 biHeight），直接接收 PBGRA 像素。
        let mut bitmap_info = Gdi::BITMAPINFO::default();
        bitmap_info.bmiHeader.biSize =
            std::mem::size_of::<Gdi::BITMAPINFOHEADER>() as u32;
        bitmap_info.bmiHeader.biWidth = width as i32;
        bitmap_info.bmiHeader.biHeight = -(height as i32);
        bitmap_info.bmiHeader.biPlanes = 1;
        bitmap_info.bmiHeader.biBitCount = 32;
        bitmap_info.bmiHeader.biSizeImage = stride * height;

        let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
        let bitmap = CreateDIBSection(
            None,
            &bitmap_info,
            DIB_RGB_COLORS,
            &mut bits,
            None,
            0,
        )?;

        let buffer =
            std::slice::from_raw_parts_mut(bits as *mut u8, (stride * height) as usize);
        scaler.CopyPixels(std::ptr::null(), stride, buffer)?;

        Ok(bitmap)
    }
}

unsafe extern "system" fn wndproc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    unsafe {
        match msg {
            WM_PAINT => {
                let mut ps = PAINTSTRUCT::default();
                let hdc = BeginPaint(hwnd, &mut ps);
                // CreateWindow 返回前可能已触发绘制，此时 context 尚未挂上，
                // 空画一次即可，避免系统因没有 BeginPaint 而反复重绘。
                if let Some(context) = context_mut(hwnd) {
                    paint(hdc, context);
                }
                let _ = EndPaint(hwnd, &ps);
                LRESULT(0)
            }
            WM_TIMER => {
                if let Some(context) = context_mut(hwnd) {
                    // 每帧约前进 12 度，配合 16ms 定时器形成流畅旋转。
                    context.angle += 0.21;
                    if context.angle > std::f32::consts::TAU {
                        context.angle -= std::f32::consts::TAU;
                    }
                    let _ = Gdi::InvalidateRect(Some(hwnd), None, false);
                }
                LRESULT(0)
            }
            // 背景统一在 WM_PAINT 画，这里直接确认，避免两次绘制造成闪烁。
            WM_ERASEBKGND => LRESULT(1),
            WM_CLOSE => {
                let _ = DestroyWindow(hwnd);
                LRESULT(0)
            }
            WM_DESTROY => {
                PostQuitMessage(0);
                LRESULT(0)
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }
}

fn context_mut(hwnd: HWND) -> Option<&'static mut SplashContext> {
    unsafe {
        let raw = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut SplashContext;
        if raw.is_null() {
            None
        } else {
            Some(&mut *raw)
        }
    }
}

fn paint(hdc: Gdi::HDC, context: &mut SplashContext) {
    unsafe {
        // 背景 #f4f5f8。
        let background = CreateSolidBrush(rgb(244, 245, 248));
        let full = RECT {
            left: 0,
            top: 0,
            right: context.win_w,
            bottom: context.win_h,
        };
        FillRect(hdc, &full, background);
        let _ = DeleteObject(HGDIOBJ(background.0));

        let scale = context.scale;

        // Logo 居中，顶部留 44 逻辑像素。
        let logo_x = (context.win_w - context.logo_size) / 2;
        let logo_y = (44.0 * scale).round() as i32;
        let memory_dc = CreateCompatibleDC(Some(hdc));
        let previous = SelectObject(memory_dc, HGDIOBJ(context.logo.0));
        let blend = BLENDFUNCTION {
            BlendOp: AC_SRC_OVER as u8,
            BlendFlags: 0,
            SourceConstantAlpha: 255,
            AlphaFormat: AC_SRC_ALPHA as u8,
        };
        let _ = AlphaBlend(
            hdc,
            logo_x,
            logo_y,
            context.logo_size,
            context.logo_size,
            memory_dc,
            0,
            0,
            context.logo_size,
            context.logo_size,
            blend,
        );
        let _ = SelectObject(memory_dc, previous);
        let _ = DeleteDC(memory_dc);

        // 标题。
        let title_font = CreateFontW(
            (20.0 * scale).round() as i32,
            0,
            0,
            0,
            600,
            0,
            0,
            0,
            Gdi::DEFAULT_CHARSET,
            Gdi::OUT_TT_PRECIS,
            Gdi::CLIP_DEFAULT_PRECIS,
            Gdi::CLEARTYPE_QUALITY,
            Gdi::DEFAULT_PITCH.0 as u32,
            windows::core::w!("Segoe UI"),
        );
        let previous_font = SelectObject(hdc, HGDIOBJ(title_font.0));
        SetBkMode(hdc, TRANSPARENT);
        SetTextColor(hdc, rgb(29, 36, 51));
        let mut title = wide_buffer(windows::core::w!("Transnap"));
        let mut title_rect = RECT {
            left: 0,
            top: (132.0 * scale).round() as i32,
            right: context.win_w,
            bottom: (160.0 * scale).round() as i32,
        };
        DrawTextW(
            hdc,
            &mut title,
            &mut title_rect,
            Gdi::DT_CENTER | Gdi::DT_VCENTER | Gdi::DT_SINGLELINE,
        );

        // 副标题。
        let subtitle_font = CreateFontW(
            (13.0 * scale).round() as i32,
            0,
            0,
            0,
            400,
            0,
            0,
            0,
            Gdi::DEFAULT_CHARSET,
            Gdi::OUT_TT_PRECIS,
            Gdi::CLIP_DEFAULT_PRECIS,
            Gdi::CLEARTYPE_QUALITY,
            Gdi::DEFAULT_PITCH.0 as u32,
            windows::core::w!("Segoe UI"),
        );
        let _ = SelectObject(hdc, HGDIOBJ(subtitle_font.0));
        SetTextColor(hdc, rgb(107, 114, 128));
        let mut subtitle = wide_buffer(windows::core::w!("正在启动…"));
        let mut subtitle_rect = RECT {
            left: 0,
            top: (162.0 * scale).round() as i32,
            right: context.win_w,
            bottom: (186.0 * scale).round() as i32,
        };
        DrawTextW(
            hdc,
            &mut subtitle,
            &mut subtitle_rect,
            Gdi::DT_CENTER | Gdi::DT_VCENTER | Gdi::DT_SINGLELINE,
        );

        draw_spinner(hdc, context);

        // 恢复原字体并清理两个字体。
        let _ = SelectObject(hdc, previous_font);
        let _ = DeleteObject(HGDIOBJ(title_font.0));
        let _ = DeleteObject(HGDIOBJ(subtitle_font.0));
    }
}

fn draw_spinner(hdc: Gdi::HDC, context: &SplashContext) {
    unsafe {
        let scale = context.scale;
        let center_x = context.win_w / 2;
        let center_y = (222.0 * scale).round() as i32;
        let ring_radius = (13.0 * scale).round() as i32;
        let dot_radius = (3.5 * scale).round() as i32;
        const DOT_COUNT: i32 = 8;

        for i in 0..DOT_COUNT {
            // i=0 为旋转头部，用实心品牌蓝；越靠后颜色越浅。
            let fraction = i as f32 / DOT_COUNT as f32;
            let theta = context.angle + fraction * std::f32::consts::TAU;
            let point_x = center_x as f32 + ring_radius as f32 * theta.cos();
            let point_y = center_y as f32 + ring_radius as f32 * theta.sin();
            let left = (point_x - dot_radius as f32).round() as i32;
            let top = (point_y - dot_radius as f32).round() as i32;
            let right = (point_x + dot_radius as f32).round() as i32;
            let bottom = (point_y + dot_radius as f32).round() as i32;

            let color = lerp_color((190, 205, 250), (59, 108, 246), 1.0 - fraction);
            let brush = CreateSolidBrush(color);
            let previous = SelectObject(hdc, HGDIOBJ(brush.0));
            let _ = Gdi::Ellipse(hdc, left, top, right, bottom);
            let _ = SelectObject(hdc, previous);
            let _ = DeleteObject(HGDIOBJ(brush.0));
        }
    }
}

/// COLORREF 按 0x00BBGGRR 存放。
fn rgb(r: u8, g: u8, b: u8) -> COLORREF {
    COLORREF(r as u32 | (g as u32) << 8 | (b as u32) << 16)
}

fn lerp_color(c0: (u8, u8, u8), c1: (u8, u8, u8), t: f32) -> COLORREF {
    let mix = |a: u8, b: u8| -> u8 { (a as f32 + (b as f32 - a as f32) * t).round() as u8 };
    rgb(mix(c0.0, c1.0), mix(c0.1, c1.1), mix(c0.2, c1.2))
}

/// 把 PCWSTR（不含结尾 null）复制到可变动的 Vec，供 DrawTextW 使用。
fn wide_buffer(value: PCWSTR) -> Vec<u16> {
    unsafe { value.as_wide().to_vec() }
}
