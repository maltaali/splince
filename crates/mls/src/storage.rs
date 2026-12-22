//! Turns OpenMLS' in-memory key-value storage into a byte string and back, so the caller can
//! encrypt it and write it atomically. Layout: repeated (u32 length, bytes), key then value.

use openmls_rust_crypto::{MemoryStorage, OpenMlsRustCrypto};
use openmls_traits::OpenMlsProvider;
use wasm_bindgen::JsError;

pub fn dump(storage: &MemoryStorage) -> Vec<u8> {
    let values = storage.values.read().expect("single-threaded");
    let mut out = Vec::new();
    for part in values.iter().flat_map(|(key, value)| [key, value]) {
        out.extend_from_slice(&(part.len() as u32).to_le_bytes());
        out.extend_from_slice(part);
    }
    out
}

pub fn provider(mut bytes: &[u8]) -> Result<OpenMlsRustCrypto, JsError> {
    let provider = OpenMlsRustCrypto::default();
    {
        let mut values = provider.storage().values.write().expect("single-threaded");
        while !bytes.is_empty() {
            let key = take(&mut bytes)?;
            let value = take(&mut bytes)?;
            values.insert(key, value);
        }
    }
    Ok(provider)
}

fn take(bytes: &mut &[u8]) -> Result<Vec<u8>, JsError> {
    let corrupt = || JsError::new("stored group is corrupt");
    let (length, rest) = bytes.split_first_chunk::<4>().ok_or_else(corrupt)?;
    let (part, rest) = rest
        .split_at_checked(u32::from_le_bytes(*length) as usize)
        .ok_or_else(corrupt)?;
    *bytes = rest;
    Ok(part.to_vec())
}
