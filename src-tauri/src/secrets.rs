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
//! - The API key is sealed with AES-256-GCM using a fresh 12-byte nonce each
//!   time. The envelope is standard Base64(`nonce ‖ ciphertext+tag`), written
//!   atomically to `app_config_dir/api-key.vault`, also `0600`.
//!
//! Rebuilding the binary never changes these files, so reads never prompt.
//! Writes go through a temp file plus rename, so a crash cannot leave a partial
//! write. A missing or corrupt vault simply yields an empty key rather than
//! panicking.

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

/// Read the stored API key, returning an empty string when none exists or the
/// vault cannot be read.
pub fn load_api_key(app: &AppHandle) -> String {
    let Ok(dek) = load_or_create_dek(app) else {
        return String::new();
    };
    let Ok(dir) = config_dir(app) else {
        return String::new();
    };
    let Ok(envelope) = std::fs::read_to_string(dir.join(VAULT_FILE)) else {
        return String::new();
    };
    match open(&dek, &envelope) {
        Ok(bytes) => String::from_utf8(bytes).unwrap_or_default(),
        Err(_) => String::new(),
    }
}

/// Persist the API key. An empty value removes the vault entry; any other value
/// is sealed and written.
pub fn save_api_key(app: &AppHandle, key: &str) -> Result<(), String> {
    let dir = config_dir(app)?;
    let path = dir.join(VAULT_FILE);
    if key.is_empty() {
        let _ = std::fs::remove_file(&path);
        return Ok(());
    }
    let dek = load_or_create_dek(app)?;
    let envelope = seal(&dek, key.as_bytes())?;
    write_atomic(&path, envelope.as_bytes())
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
}
