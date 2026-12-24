//! Local encrypted credential vault.
//!
//! The OS keychain ties an entry to the calling binary's signature. Debug and
//! ad-hoc signed builds get a new code signature on every recompile, which
//! invalidates the keychain authorization and re-prompts for the login password
//! (the same problem that drove the R162 redesign in the sibling app). Storing
//! the provider API key in a local, file-system-protected vault removes that
//! coupling entirely:
//!
//! - A 32-byte data encryption key (DEK) lives at `app_config_dir/dek.key`,
//!   created once and protected with `0600` permissions.
//! - Each provider's API key is sealed with AES-256-GCM using a fresh 12-byte
//!   nonce. The vault file `app_config_dir/api-key.vault` is a JSON map of
//!   `provider id -> Base64(nonce ‖ ciphertext+tag)`, also `0600`, so switching
//!   providers keeps every previously entered key.
//!
//! Rebuilding the binary never changes these files, so reads never prompt.
//! Writes go through a temp file plus rename, so a crash cannot leave a partial
//! write. A missing or corrupt vault simply yields an empty key rather than
//! panicking. A vault written by older builds as a single bare envelope is
//! migrated once into the map and attributed to the active provider.

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use rand::RngCore;
use tauri::{AppHandle, Manager};

const DEK_FILE: &str = "dek.key";
const VAULT_FILE: &str = "api-key.vault";
const NONCE_LEN: usize = 12;
const TAG_LEN: usize = 16;

fn config_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    Ok(dir)
}

/// Load the DEK, generating and persisting a new random one on first use.
fn load_or_create_dek(app: &AppHandle) -> Result<[u8; 32], String> {
    let path = config_dir(app)?.join(DEK_FILE);
    if let Ok(bytes) = std::fs::read(&path)
        && bytes.len() == 32
    {
        let mut dek = [0u8; 32];
        dek.copy_from_slice(&bytes);
        return Ok(dek);
    }

    let mut dek = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut dek);
    write_atomic(&path, &dek)?;
    Ok(dek)
}

/// Seal plaintext as Base64(`nonce ‖ ciphertext+tag`) under the given DEK.
fn seal(dek: &[u8; 32], plaintext: &[u8]) -> Result<String, String> {
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(dek));
    let mut nonce_bytes = [0u8; NONCE_LEN];
    rand::thread_rng().fill_bytes(&mut nonce_bytes);
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&nonce_bytes), plaintext)
        .map_err(|error| format!("encryption failed: {error}"))?;
    let mut out = Vec::with_capacity(NONCE_LEN + ciphertext.len());
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&ciphertext);
    Ok(STANDARD.encode(out))
}

/// Open a Base64(`nonce ‖ ciphertext+tag`) envelope, verifying the GCM tag.
fn open(dek: &[u8; 32], envelope: &str) -> Result<Vec<u8>, String> {
    let raw = STANDARD
        .decode(envelope.trim())
        .map_err(|error| format!("invalid envelope encoding: {error}"))?;
    if raw.len() < NONCE_LEN + TAG_LEN {
        return Err("envelope too short".to_string());
    }
    let (nonce_bytes, ciphertext) = raw.split_at(NONCE_LEN);
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(dek));
    cipher
        .decrypt(Nonce::from_slice(nonce_bytes), ciphertext)
        .map_err(|_| "decryption failed (wrong key or corrupt data)".to_string())
}

/// Atomically write bytes to `path` via a temp file, restricting it to `0600`.
fn write_atomic(path: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, bytes).map_err(|error| format!("write failed: {error}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600))
            .map_err(|error| error.to_string())?;
    }
    std::fs::rename(&tmp, path).map_err(|error| format!("rename failed: {error}"))
}

/// On-disk vault: provider id -> sealed envelope.
#[derive(serde::Serialize, serde::Deserialize, Default)]
struct VaultFile {
    keys: std::collections::BTreeMap<String, String>,
}

fn vault_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(config_dir(app)?.join(VAULT_FILE))
}

/// Read the API key for `provider_id`, returning an empty string when none is
/// stored. A legacy bare envelope from older builds is decrypted as a fallback
/// regardless of the requested id.
pub fn load_api_key(app: &AppHandle, provider_id: &str) -> String {
    let Ok(dek) = load_or_create_dek(app) else {
        return String::new();
    };
    let Ok(path) = vault_path(app) else {
        return String::new();
    };
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return String::new();
    };

    if let Ok(vault) = serde_json::from_str::<VaultFile>(&raw) {
        return vault
            .keys
            .get(provider_id)
            .and_then(|envelope| open(&dek, envelope).ok())
            .map(|bytes| String::from_utf8(bytes).unwrap_or_default())
            .unwrap_or_default();
    }

    // Legacy single-envelope fallback.
    open(&dek, raw.trim())
        .map(|bytes| String::from_utf8(bytes).unwrap_or_default())
        .unwrap_or_default()
}

/// Persist the API key for `provider_id`. An empty value removes just that
/// entry; other providers' keys are preserved. A legacy bare-envelope file is
/// superseded by the new map.
pub fn save_api_key(app: &AppHandle, provider_id: &str, key: &str) -> Result<(), String> {
    let dek = load_or_create_dek(app)?;
    let path = vault_path(app)?;

    let mut vault = std::fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str::<VaultFile>(&raw).ok())
        .unwrap_or_default();

    if key.is_empty() {
        vault.keys.remove(provider_id);
    } else {
        let envelope = seal(&dek, key.as_bytes())?;
        vault.keys.insert(provider_id.to_string(), envelope);
    }

    let json = serde_json::to_string_pretty(&vault).map_err(|error| error.to_string())?;
    write_atomic(&path, json.as_bytes())
}

/// Migrate a legacy bare-envelope vault into the map, attributing the key to
/// `provider_id`. No-op when the file is already in the new format or absent.
pub fn migrate_legacy(app: &AppHandle, provider_id: &str) -> Result<(), String> {
    let dek = load_or_create_dek(app)?;
    let path = vault_path(app)?;
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return Ok(());
    };
    if serde_json::from_str::<VaultFile>(&raw).is_ok() {
        return Ok(());
    }

    let mut vault = VaultFile::default();
    if let Ok(bytes) = open(&dek, raw.trim()) {
        let plain = String::from_utf8(bytes).unwrap_or_default();
        if !plain.is_empty() {
            vault
                .keys
                .insert(provider_id.to_string(), seal(&dek, plain.as_bytes())?);
            let json = serde_json::to_string_pretty(&vault).map_err(|error| error.to_string())?;
            write_atomic(&path, json.as_bytes())?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seal_open_roundtrip() {
        let dek = [7u8; 32];
        let plaintext = b"sk-secret-123456";
        let envelope = seal(&dek, plaintext).unwrap();
        assert!(!envelope.contains("sk-secret"));
        let back = open(&dek, &envelope).unwrap();
        assert_eq!(back, plaintext);
    }

    #[test]
    fn same_plaintext_seals_differently() {
        let dek = [9u8; 32];
        let a = seal(&dek, b"same").unwrap();
        let b = seal(&dek, b"same").unwrap();
        assert_ne!(a, b, "a random nonce must make envelopes differ");
    }

    #[test]
    fn wrong_dek_fails() {
        let envelope = seal(&[1u8; 32], b"secret").unwrap();
        assert!(open(&[2u8; 32], &envelope).is_err());
    }

    #[test]
    fn tampered_envelope_fails() {
        let dek = [3u8; 32];
        let mut envelope = seal(&dek, b"secret").unwrap();
        envelope.push_str("AA");
        assert!(open(&dek, &envelope).is_err());
    }

    #[test]
    fn malformed_envelope_fails() {
        let dek = [4u8; 32];
        assert!(open(&dek, "not base64!!!").is_err());
        let short = STANDARD.encode([0u8; 10]);
        assert!(open(&dek, &short).is_err());
    }

    #[test]
    fn atomic_write_then_read_back() {
        let path =
            std::env::temp_dir().join(format!("transnap-vault-{}.vault", std::process::id()));
        write_atomic(&path, b"persisted").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"persisted");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        std::fs::remove_file(&path).unwrap();
    }

    #[test]
    fn vault_map_keeps_each_provider_separate() {
        let dek = [5u8; 32];
        let mut vault = VaultFile::default();
        vault
            .keys
            .insert("custom".to_string(), seal(&dek, b"key-a").unwrap());
        vault
            .keys
            .insert("deepseek".to_string(), seal(&dek, b"key-b").unwrap());

        let json = serde_json::to_string(&vault).unwrap();
        let back: VaultFile = serde_json::from_str(&json).unwrap();
        assert_eq!(
            open(&dek, back.keys.get("custom").unwrap()).unwrap(),
            b"key-a"
        );
        assert_eq!(
            open(&dek, back.keys.get("deepseek").unwrap()).unwrap(),
            b"key-b"
        );
    }

    #[test]
    fn legacy_bare_envelope_is_not_a_json_map() {
        let dek = [6u8; 32];
        let envelope = seal(&dek, b"old").unwrap();
        // The legacy single envelope must fail map parsing so migration runs,
        // yet remain directly decryptable.
        assert!(serde_json::from_str::<VaultFile>(&envelope).is_err());
        assert_eq!(open(&dek, &envelope).unwrap(), b"old");
    }
}
