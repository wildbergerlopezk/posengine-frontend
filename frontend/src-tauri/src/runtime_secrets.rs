use crate::supervisor::{SecretString, secure_directory};
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::ptr;
use zeroize::{Zeroize, Zeroizing};

const FILE_NAME: &str = "backend-secrets.dpapi";
const ENTROPY: &[u8] = b"PosEngine/Desktop/BackendSecrets/v1";
const SECRET_BYTES: usize = 48;

#[derive(Serialize, Deserialize)]
struct ProtectedRuntimeSecrets {
    schema_version: u8,
    jwt_secret: String,
}

impl Drop for ProtectedRuntimeSecrets {
    fn drop(&mut self) {
        self.jwt_secret.zeroize();
    }
}

pub(crate) fn load_or_create(app_local_data_directory: &Path) -> Result<SecretString, String> {
    let directory = app_local_data_directory.join("credentials");
    fs::create_dir_all(&directory)
        .map_err(|_| "Cannot create the private PosEngine credentials directory.".to_string())?;
    secure_directory(&directory)?;
    let path = directory.join(FILE_NAME);
    if path.exists() {
        return load(&path);
    }

    let mut jwt = Zeroizing::new(random_hex_secret()?);
    let mut payload = Zeroizing::new(
        serde_json::to_vec(&ProtectedRuntimeSecrets {
            schema_version: 1,
            jwt_secret: jwt.to_string(),
        })
        .map_err(|_| "Cannot encode PosEngine runtime credentials.".to_string())?,
    );
    let protected = Zeroizing::new(dpapi_protect(&payload)?);
    payload.zeroize();
    let result = persist_new_file(&directory, &path, &protected);
    jwt.zeroize();
    match result {
        Ok(()) => load(&path),
        Err(_error) if path.exists() => load(&path),
        Err(error) => Err(error),
    }
}

fn load(path: &Path) -> Result<SecretString, String> {
    let encrypted = fs::read(path)
        .map_err(|_| "PosEngine runtime credentials could not be read.".to_string())?;
    if encrypted.is_empty() || encrypted.len() > 16 * 1024 {
        return Err("PosEngine runtime credentials have an invalid size.".into());
    }
    let mut plaintext = Zeroizing::new(dpapi_unprotect(&encrypted)?);
    let mut values: ProtectedRuntimeSecrets = serde_json::from_slice(&plaintext)
        .map_err(|_| "PosEngine runtime credentials could not be decoded.".to_string())?;
    plaintext.zeroize();
    if values.schema_version != 1 || !valid_secret(&values.jwt_secret) {
        return Err("PosEngine runtime credentials have an invalid format.".into());
    }
    Ok(SecretString::new(std::mem::take(&mut values.jwt_secret)))
}

fn valid_secret(value: &str) -> bool {
    value.len() == SECRET_BYTES * 2 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn random_hex_secret() -> Result<String, String> {
    use windows_sys::Win32::Security::Cryptography::{
        BCRYPT_USE_SYSTEM_PREFERRED_RNG, BCryptGenRandom,
    };
    let mut bytes = [0_u8; SECRET_BYTES];
    // SAFETY: `bytes` is a valid writable buffer and the system-preferred RNG needs no handle.
    let status = unsafe {
        BCryptGenRandom(
            ptr::null_mut(),
            bytes.as_mut_ptr(),
            bytes.len() as u32,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        )
    };
    if status < 0 {
        bytes.zeroize();
        return Err("Windows could not generate PosEngine runtime credentials.".into());
    }
    let mut value = String::with_capacity(SECRET_BYTES * 2);
    for byte in bytes {
        use std::fmt::Write as _;
        let _ = write!(value, "{byte:02x}");
    }
    bytes.zeroize();
    Ok(value)
}

fn persist_new_file(directory: &Path, path: &Path, contents: &[u8]) -> Result<(), String> {
    let temporary: PathBuf = directory.join(format!(".{FILE_NAME}.{}.tmp", std::process::id()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(|_| "Cannot create the protected PosEngine credentials file.".to_string())?;
    let write_result = file
        .write_all(contents)
        .and_then(|_| file.sync_all())
        .map_err(|_| "Cannot persist the protected PosEngine credentials file.".to_string());
    drop(file);
    if let Err(error) = write_result {
        let _ = fs::remove_file(&temporary);
        return Err(error);
    }
    secure_directory(directory)?;
    match fs::hard_link(&temporary, path) {
        Ok(()) => {
            fs::remove_file(&temporary).map_err(|_| {
                "Protected PosEngine credentials were saved but temporary cleanup failed."
                    .to_string()
            })?;
            secure_directory(directory)
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            let _ = fs::remove_file(&temporary);
            Err("Protected PosEngine credentials were created concurrently.".into())
        }
        Err(_) => {
            let _ = fs::remove_file(&temporary);
            Err("Cannot atomically save the protected PosEngine credentials file.".into())
        }
    }
}

#[repr(C)]
struct DataBlob {
    size: u32,
    data: *mut u8,
}

#[link(name = "crypt32")]
unsafe extern "system" {
    fn CryptProtectData(
        input: *const DataBlob,
        description: *const u16,
        entropy: *const DataBlob,
        reserved: *mut std::ffi::c_void,
        prompt: *mut std::ffi::c_void,
        flags: u32,
        output: *mut DataBlob,
    ) -> i32;
    fn CryptUnprotectData(
        input: *const DataBlob,
        description: *mut *mut u16,
        entropy: *const DataBlob,
        reserved: *mut std::ffi::c_void,
        prompt: *mut std::ffi::c_void,
        flags: u32,
        output: *mut DataBlob,
    ) -> i32;
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn LocalFree(memory: *mut std::ffi::c_void) -> *mut std::ffi::c_void;
}

fn dpapi_protect(plaintext: &[u8]) -> Result<Vec<u8>, String> {
    if plaintext.is_empty() || plaintext.len() > u32::MAX as usize {
        return Err("PosEngine runtime credentials have an invalid size.".into());
    }
    let entropy = DataBlob {
        size: ENTROPY.len() as u32,
        data: ENTROPY.as_ptr() as *mut u8,
    };
    let input = DataBlob {
        size: plaintext.len() as u32,
        data: plaintext.as_ptr() as *mut u8,
    };
    let mut output = DataBlob {
        size: 0,
        data: ptr::null_mut(),
    };
    // SAFETY: input and entropy point to valid buffers; DPAPI initializes output.
    let success = unsafe {
        CryptProtectData(
            &input,
            ptr::null(),
            &entropy,
            ptr::null_mut(),
            ptr::null_mut(),
            1,
            &mut output,
        )
    };
    if success == 0 || output.data.is_null() || output.size == 0 {
        return Err("Windows could not protect PosEngine runtime credentials.".into());
    }
    // SAFETY: DPAPI owns this initialized buffer until LocalFree.
    let encrypted =
        unsafe { std::slice::from_raw_parts(output.data, output.size as usize) }.to_vec();
    // SAFETY: the buffer was allocated by DPAPI and must be released with LocalFree.
    unsafe { LocalFree(output.data.cast()) };
    Ok(encrypted)
}

fn dpapi_unprotect(encrypted: &[u8]) -> Result<Vec<u8>, String> {
    let entropy = DataBlob {
        size: ENTROPY.len() as u32,
        data: ENTROPY.as_ptr() as *mut u8,
    };
    let input = DataBlob {
        size: encrypted.len() as u32,
        data: encrypted.as_ptr() as *mut u8,
    };
    let mut output = DataBlob {
        size: 0,
        data: ptr::null_mut(),
    };
    // SAFETY: input and entropy point to valid buffers; DPAPI initializes output.
    let success = unsafe {
        CryptUnprotectData(
            &input,
            ptr::null_mut(),
            &entropy,
            ptr::null_mut(),
            ptr::null_mut(),
            1,
            &mut output,
        )
    };
    if success == 0 || output.data.is_null() || output.size == 0 {
        return Err("Windows could not decrypt PosEngine runtime credentials for this user.".into());
    }
    // SAFETY: DPAPI owns this initialized buffer until LocalFree.
    let plaintext =
        unsafe { std::slice::from_raw_parts(output.data, output.size as usize) }.to_vec();
    // SAFETY: clear the DPAPI allocation before freeing it.
    unsafe {
        ptr::write_bytes(output.data, 0, output.size as usize);
        LocalFree(output.data.cast());
    }
    Ok(plaintext)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static TEST_ID: AtomicUsize = AtomicUsize::new(0);

    fn isolated_directory() -> PathBuf {
        let directory = std::env::temp_dir().join(format!(
            "posengine-runtime-secrets-test-{}-{}",
            std::process::id(),
            TEST_ID.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&directory);
        fs::create_dir_all(&directory).unwrap();
        directory
    }

    #[test]
    fn creates_dpapi_protected_jwt_secret_and_reloads_it() {
        let root = isolated_directory();
        let jwt = load_or_create(&root).unwrap();
        assert!(valid_secret(jwt.expose()));
        let file = root.join("credentials").join(FILE_NAME);
        let encrypted = fs::read(&file).unwrap();
        assert!(!String::from_utf8_lossy(&encrypted).contains(jwt.expose()));
        let jwt_again = load_or_create(&root).unwrap();
        assert_eq!(jwt.expose(), jwt_again.expose());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rejects_corrupt_dpapi_credentials_without_replacing_them() {
        let root = isolated_directory();
        let credentials = root.join("credentials");
        fs::create_dir_all(&credentials).unwrap();
        let file = credentials.join(FILE_NAME);
        fs::write(&file, b"not DPAPI").unwrap();
        let before = fs::read(&file).unwrap();
        assert!(load_or_create(&root).is_err());
        assert_eq!(fs::read(&file).unwrap(), before);
        fs::remove_dir_all(root).unwrap();
    }
}
