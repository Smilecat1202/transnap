use keyring::Entry;

const SERVICE: &str = "transnap";
const ACCOUNT: &str = "provider-api-key";

fn entry() -> Result<Entry, String> {
    Entry::new(SERVICE, ACCOUNT).map_err(|error| error.to_string())
}

/// Read the stored API key, returning an empty string when none exists.
pub fn load_api_key() -> String {
    match entry() {
        Ok(entry) => entry.get_password().unwrap_or_default(),
        Err(_) => String::new(),
    }
}

/// Store the API key in the OS credential store. An empty key removes the
/// existing entry (a missing entry is not an error).
pub fn save_api_key(key: &str) -> Result<(), String> {
    if key.is_empty() {
        return match entry()?.delete_credential() {
            Ok(()) => Ok(()),
            Err(_) => Ok(()),
        };
    }
    entry()?
        .set_password(key)
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keyring_roundtrip_and_delete() {
        let first = "transnap-test-secret-123";
        save_api_key(first).expect("save first key");
        assert_eq!(load_api_key(), first);

        let second = "transnap-test-secret-456";
        save_api_key(second).expect("overwrite key");
        assert_eq!(load_api_key(), second);

        save_api_key("").expect("clear key");
        assert_eq!(load_api_key(), "");

        // Clearing an already-missing entry must not error.
        save_api_key("").expect("clear missing key");
    }
}
