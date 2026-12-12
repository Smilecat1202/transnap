//! Batch file renaming. A two-phase commit moves every source through a unique
//! temporary name first, so swaps and chains (a→b, b→a) resolve correctly.
//! Existing destinations are never overwritten.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
pub struct RenameEntry {
    pub path: String,
    pub new_path: String,
}

#[derive(Serialize)]
pub struct RenameResult {
    pub succeeded: Vec<(String, String)>,
    pub failed: Vec<(String, String)>,
}

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

fn unique_temp_name(source: &Path) -> Option<PathBuf> {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = TEMP_COUNTER.fetch_add(1, Ordering::SeqCst);
    let name = format!(".transnap-tmp-{stamp}-{seq}");
    source.parent().map(|parent| parent.join(name))
}

struct Planned {
    source: PathBuf,
    target: PathBuf,
    original: String,
    renamed: String,
}

#[tauri::command]
pub fn rename_files(entries: Vec<RenameEntry>) -> Result<RenameResult, String> {
    let mut result = RenameResult {
        succeeded: Vec::new(),
        failed: Vec::new(),
    };

    // Every source moves to a temp name in phase 1, so a target that is itself a
    // batch source will be vacated. A target outside the batch must not exist.
    let source_set: HashSet<String> = entries.iter().map(|e| e.path.clone()).collect();

    // Validate first and collect a plan; nothing on disk changes yet.
    let mut planned: Vec<Planned> = Vec::new();
    let mut targets: HashSet<String> = HashSet::new();
    for entry in entries {
        if entry.path == entry.new_path {
            continue; // unchanged, nothing to do
        }
        let source = Path::new(&entry.path);
        let target = Path::new(&entry.new_path);

        if !source.exists() {
            result.failed.push((entry.path, "源文件不存在".to_string()));
        } else if !targets.insert(entry.new_path.clone()) {
            result
                .failed
                .push((entry.path, "批次内目标重复".to_string()));
        } else if target.exists() && !source_set.contains(&entry.new_path) {
            result
                .failed
                .push((entry.path, "目标已存在，未覆盖".to_string()));
        } else {
            planned.push(Planned {
                source: source.to_path_buf(),
                target: target.to_path_buf(),
                original: entry.path,
                renamed: entry.new_path,
            });
        }
    }

    // Phase 1: source → unique temporary name (same directory, same volume).
    let mut staged: Vec<(PathBuf, Planned)> = Vec::new();
    for item in planned {
        match unique_temp_name(&item.source) {
            Some(temp) => match std::fs::rename(&item.source, &temp) {
                Ok(()) => staged.push((temp, item)),
                Err(error) => result
                    .failed
                    .push((item.original, format!("重命名失败：{error}"))),
            },
            None => result
                .failed
                .push((item.original, "无法确定临时文件名".to_string())),
        }
    }

    // Phase 2: temporary → final name; roll back to the original on failure.
    for (temp, item) in staged {
        match std::fs::rename(&temp, &item.target) {
            Ok(()) => result.succeeded.push((item.original, item.renamed)),
            Err(error) => {
                let _ = std::fs::rename(&temp, &item.source);
                result
                    .failed
                    .push((item.original, format!("重命名失败：{error}")));
            }
        }
    }

    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unique_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "transnap-rename-{tag}-{}",
            TEMP_COUNTER.fetch_add(1, Ordering::SeqCst)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn entry(path: &Path, new_path: &Path) -> RenameEntry {
        RenameEntry {
            path: path.to_string_lossy().to_string(),
            new_path: new_path.to_string_lossy().to_string(),
        }
    }

    #[test]
    fn renames_basic() {
        let dir = unique_dir("basic");
        let source = dir.join("a.txt");
        std::fs::write(&source, b"x").unwrap();
        let target = dir.join("b.txt");

        let result = rename_files(vec![entry(&source, &target)]).unwrap();
        assert_eq!(result.succeeded.len(), 1);
        assert!(result.failed.is_empty());
        assert!(!source.exists() && target.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn swaps_two_files_without_data_loss() {
        let dir = unique_dir("swap");
        let a = dir.join("a.txt");
        let b = dir.join("b.txt");
        std::fs::write(&a, b"content-a").unwrap();
        std::fs::write(&b, b"content-b").unwrap();

        // a→b and b→a in one batch.
        let result = rename_files(vec![entry(&a, &b), entry(&b, &a)]).unwrap();
        assert_eq!(
            result.succeeded.len(),
            2,
            "both should succeed: {:?}",
            result.failed
        );
        assert_eq!(std::fs::read(&b).unwrap(), b"content-a");
        assert_eq!(std::fs::read(&a).unwrap(), b"content-b");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn refuses_existing_destination() {
        let dir = unique_dir("exists");
        let source = dir.join("a.txt");
        let target = dir.join("b.txt");
        std::fs::write(&source, b"a").unwrap();
        std::fs::write(&target, b"keep-me").unwrap();

        let result = rename_files(vec![entry(&source, &target)]).unwrap();
        assert_eq!(result.succeeded.len(), 0);
        assert_eq!(result.failed.len(), 1);
        // Both original files stay untouched.
        assert_eq!(std::fs::read(&source).unwrap(), b"a");
        assert_eq!(std::fs::read(&target).unwrap(), b"keep-me");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn skips_unchanged_entries() {
        let dir = unique_dir("unchanged");
        let file = dir.join("a.txt");
        std::fs::write(&file, b"a").unwrap();
        let result = rename_files(vec![entry(&file, &file)]).unwrap();
        assert!(result.succeeded.is_empty() && result.failed.is_empty());
        assert!(file.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
