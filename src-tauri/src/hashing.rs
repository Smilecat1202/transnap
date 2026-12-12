//! Streaming file hashing. The file is read once in fixed chunks and fed to
//! four digesters simultaneously, so even multi-GB files stay memory-bounded.

use serde::Serialize;
use sha2::Digest;
use std::fs::File;
use std::io::Read;
use std::path::Path;

const CHUNK: usize = 8192;

#[derive(Serialize)]
pub struct FileHashes {
    pub md5: String,
    pub sha1: String,
    pub sha256: String,
    pub sha512: String,
    pub size: u64,
}

fn hex_lower(digest: impl AsRef<[u8]>) -> String {
    digest
        .as_ref()
        .iter()
        .map(|byte| format!("{:02x}", byte))
        .collect()
}

fn hash_reader<R: Read>(reader: &mut R) -> Result<FileHashes, String> {
    let mut md5 = md5::Md5::new();
    let mut sha1 = sha1::Sha1::new();
    let mut sha256 = sha2::Sha256::new();
    let mut sha512 = sha2::Sha512::new();

    let mut buffer = [0u8; CHUNK];
    let mut size = 0u64;
    loop {
        let read = reader.read(&mut buffer).map_err(|err| err.to_string())?;
        if read == 0 {
            break;
        }
        let chunk = &buffer[..read];
        md5.update(chunk);
        sha1.update(chunk);
        sha256.update(chunk);
        sha512.update(chunk);
        size += read as u64;
    }

    Ok(FileHashes {
        md5: hex_lower(md5.finalize()),
        sha1: hex_lower(sha1.finalize()),
        sha256: hex_lower(sha256.finalize()),
        sha512: hex_lower(sha512.finalize()),
        size,
    })
}

#[tauri::command]
pub fn hash_file(path: String) -> Result<FileHashes, String> {
    let mut file = File::open(Path::new(&path)).map_err(|err| err.to_string())?;
    hash_reader(&mut file)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hash_bytes(bytes: &[u8]) -> FileHashes {
        let mut cursor = std::io::Cursor::new(bytes);
        hash_reader(&mut cursor).expect("hashing in-memory bytes cannot fail")
    }

    #[test]
    fn hashes_empty_input() {
        let h = hash_bytes(b"");
        assert_eq!(h.md5, "d41d8cd98f00b204e9800998ecf8427e");
        assert_eq!(h.sha1, "da39a3ee5e6b4b0d3255bfef95601890afd80709");
        assert_eq!(
            h.sha256,
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            h.sha512,
            "cf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce47d0d13c5d85f2b0ff8318d2877eec2f63b931bd47417a81a538327af927da3e"
        );
        assert_eq!(h.size, 0);
    }

    #[test]
    fn hashes_abc() {
        let h = hash_bytes(b"abc");
        assert_eq!(h.md5, "900150983cd24fb0d6963f7d28e17f72");
        assert_eq!(h.sha1, "a9993e364706816aba3e25717850c26c9cd0d89d");
        assert_eq!(
            h.sha256,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            h.sha512,
            "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f"
        );
        assert_eq!(h.size, 3);
    }

    #[test]
    fn hashes_larger_input_spanning_chunks() {
        let data = vec![0x5au8; CHUNK * 2 + 123];
        let h = hash_bytes(&data);
        assert_eq!(h.size, data.len() as u64);
        // Every digest must be lowercase hex of the expected width.
        assert_eq!(h.md5.len(), 32);
        assert_eq!(h.sha1.len(), 40);
        assert_eq!(h.sha256.len(), 64);
        assert_eq!(h.sha512.len(), 128);
        assert!(h.sha256.chars().all(|c| "0123456789abcdef".contains(c)));
    }
}
