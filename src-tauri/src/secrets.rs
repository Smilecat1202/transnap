use keyring::Entry;

const SERVICE: &str = "transnap";
const ACCOUNT: &str = "provider-api-key";

/// Minimal credential backend. Abstracting the OS keychain lets the storage
/// logic run against an in-memory backend in tests, so `cargo test` never
/// triggers a keychain permission dialog (which is modal and blocks the run).
trait CredentialStore {
    fn get(&self) -> Option<String>;
    fn set(&mut self, secret: &str);
    fn delete(&mut self);
}

/// Production backend backed by the OS credential store.
struct KeychainStore {
    entry: Entry,
}

impl CredentialStore for KeychainStore {
    fn get(&self) -> Option<String> {
        self.entry.get_password().ok()
    }

    fn set(&mut self, secret: &str) {
        let _ = self.entry.set_password(secret);
    }

    fn delete(&mut self) {
        let _ = self.entry.delete_credential();
    }
}

fn default_store() -> Result<KeychainStore, String> {
    Entry::new(SERVICE, ACCOUNT)
        .map(|entry| KeychainStore { entry })
        .map_err(|error| error.to_string())
}

/// Shared storage logic: an empty key removes the entry, any other value
/// stores it. Runs against the injected backend so it is fully testable.
fn save_to_store(store: &mut impl CredentialStore, key: &str) {
    if key.is_empty() {
        store.delete();
    } else {
        store.set(key);
    }
}

fn load_from_store(store: &impl CredentialStore) -> String {
    store.get().unwrap_or_default()
}

/// Read the stored API key, returning an empty string when none exists.
pub fn load_api_key() -> String {
    match default_store() {
        Ok(store) => load_from_store(&store),
        Err(_) => String::new(),
    }
}

/// Store the API key in the OS credential store. An empty key removes the
/// existing entry (a missing entry is not an error).
pub fn save_api_key(key: &str) -> Result<(), String> {
    let mut store = default_store()?;
    save_to_store(&mut store, key);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// In-memory backend used by tests. It never touches the OS keychain, so no
    /// permission dialog appears and the test cannot block.
    struct MemoryStore {
        secret: Option<String>,
    }

    impl CredentialStore for MemoryStore {
        fn get(&self) -> Option<String> {
            self.secret.clone()
        }

        fn set(&mut self, secret: &str) {
            self.secret = Some(secret.to_string());
        }

        fn delete(&mut self) {
            self.secret = None;
        }
    }

    #[test]
    fn credential_roundtrip_and_delete() {
        let mut store = MemoryStore { secret: None };

        save_to_store(&mut store, "transnap-test-secret-123");
        assert_eq!(load_from_store(&store), "transnap-test-secret-123");

        // Overwriting replaces the previous secret.
        save_to_store(&mut store, "transnap-test-secret-456");
        assert_eq!(load_from_store(&store), "transnap-test-secret-456");

        // An empty key clears the entry.
        save_to_store(&mut store, "");
        assert_eq!(load_from_store(&store), "");

        // Clearing an already-missing entry is a no-op, not an error.
        save_to_store(&mut store, "");
        assert_eq!(load_from_store(&store), "");
    }

    #[test]
    fn missing_secret_loads_as_empty() {
        let store = MemoryStore { secret: None };
        assert_eq!(load_from_store(&store), "");
    }
}
