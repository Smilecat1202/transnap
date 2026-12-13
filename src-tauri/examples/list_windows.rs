// Temporary diagnostic: dump every window xcap can see, in enumeration order,
// so we can judge which rectangles the automatic detector should filter.
// Run with: cargo run --example list_windows
fn main() {
    let monitors = xcap::Monitor::all().expect("list monitors");
    println!("{} monitors:", monitors.len());
    for m in &monitors {
        println!(
            "monitor name={:?} pos=({},{}) size={}x{}",
            m.name().unwrap_or_default(),
            m.x().unwrap_or(0),
            m.y().unwrap_or(0),
            m.width().unwrap_or(0),
            m.height().unwrap_or(0)
        );
    }
    println!();

    let windows = xcap::Window::all().expect("list windows");
    println!(
        "{} windows (enumeration order = front to back)\n",
        windows.len()
    );
    for (i, w) in windows.iter().enumerate() {
        let pid = w.pid().unwrap_or(0);
        let app = w.app_name().unwrap_or_default();
        let title = w.title().unwrap_or_default();
        let x = w.x().unwrap_or(0);
        let y = w.y().unwrap_or(0);
        let width = w.width().unwrap_or(0);
        let height = w.height().unwrap_or(0);
        let minimized = w.is_minimized().unwrap_or(false);
        println!(
            "#{i} pid={pid} app={app:?} title={title:?} pos=({x},{y}) size={width}x{height} minimized={minimized}"
        );
    }
}
