fn main() {
    tauri_build::build();

    // build.rs always compiles and runs on the host (macOS), so `cfg(target_os)`
    // here reports the host OS even when cross-compiling to Windows. Inspect the
    // TARGET triple instead, so Apple-only framework linking is gated on the real
    // target and does not leak into a Windows build.
    let target = std::env::var("TARGET").unwrap_or_default();
    if target.contains("apple") {
        // CGEvent keyboard synthesis for plain-text paste lives in CoreGraphics.
        println!("cargo:rustc-link-lib=framework=CoreGraphics");
        // Accessibility hit-testing (AXUIElement…) lives in ApplicationServices.
        println!("cargo:rustc-link-lib=framework=ApplicationServices");
        link_swift_compatibility();
    }
}

/// The `screencapturekit` crate compiles a Swift bridge and assumes a full Xcode
/// toolchain layout. Under Command Line Tools its hard-coded paths do not exist,
/// so the Swift back-deployment libraries are neither linked nor found at runtime.
/// Detect the real developer directory and wire them up here.
///
/// Deliberately not `cfg(target_os = "macos")`: it is called from the runtime
/// `TARGET` check above, so that call still has to compile on every host
/// (including a Windows runner building natively). The body only uses std and is
/// never invoked on non-Apple targets.
fn link_swift_compatibility() {
    use std::path::Path;
    use std::process::Command;

    let dev_dir = Command::new("xcode-select")
        .arg("-p")
        .output()
        .ok()
        .and_then(|out| {
            if out.status.success() {
                Some(String::from_utf8_lossy(&out.stdout).trim().to_string())
            } else {
                None
            }
        });

    let Some(dev_dir) = dev_dir else {
        return;
    };

    // Link-time: static compatibility libraries.
    let static_candidates = [
        format!("{dev_dir}/usr/lib/swift/macosx"),
        format!("{dev_dir}/Toolchains/XcodeDefault.xctoolchain/usr/lib/swift/macosx"),
    ];
    if let Some(lib_dir) = static_candidates
        .iter()
        .find(|path| Path::new(path).exists())
    {
        println!("cargo:rustc-link-search=native={lib_dir}");
        for library in [
            "swiftCompatibilityPacks",
            "swiftCompatibility56",
            "swiftCompatibilityConcurrency",
        ] {
            println!("cargo:rustc-link-lib=static={library}");
        }
    }

    // Runtime: libswift_Concurrency is referenced through @rpath. Dependency
    // rpath flags do not propagate to the final binary, so emit them here.
    // Prefer `/usr/lib/swift`, which dyld resolves against the in-cache system
    // runtime; the toolchain's back-deployment copy is only a last resort, since
    // loading it alongside the cache produces duplicate-class warnings.
    println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
    let rpath_candidates = [
        format!("{dev_dir}/usr/lib/swift/macosx"),
        format!("{dev_dir}/Toolchains/XcodeDefault.xctoolchain/usr/lib/swift/macosx"),
        format!("{dev_dir}/usr/lib/swift-5.5/macosx"),
    ];
    for path in rpath_candidates {
        if Path::new(&path).exists() {
            println!("cargo:rustc-link-arg=-Wl,-rpath,{path}");
        }
    }
}
