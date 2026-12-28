use serde::Serialize;
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use zeroize::Zeroizing;

const SHUTDOWN_MESSAGE: &[u8] = b"POSENGINE_SHUTDOWN\n";
const HEALTH_TIMEOUT: Duration = Duration::from_millis(2000);
const CHILD_SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(10);
const MONITOR_INTERVAL: Duration = Duration::from_millis(200);
const CHILD_LOG_FILENAME: &str = "backend-child.log";
const PREVIOUS_CHILD_LOG_FILENAME: &str = "backend-child.previous.log";
const MAX_CHILD_LOG_BYTES: u64 = 5 * 1024 * 1024;
const STARTUP_LOG_FILENAME: &str = "startup.log";
const PREVIOUS_STARTUP_LOG_FILENAME: &str = "startup.previous.log";
const MAX_STARTUP_LOG_BYTES: u64 = 1024 * 1024;

#[derive(Clone, Debug)]
pub struct SupervisorConfig {
    pub executable: PathBuf,
    pub arguments: Vec<String>,
    pub working_directory: PathBuf,
    pub state_directory: PathBuf,
    pub health_address: SocketAddr,
    pub startup_timeout: Duration,
    pub restart_delay: Duration,
    pub skip_node_version_check: bool,
    pub database_url: Option<SecretString>,
    pub jwt_secret: Option<SecretString>,
    pub expected_database_id: Option<String>,
    pub postgres_port: Option<u16>,
}

#[derive(Clone)]
pub(crate) struct SecretString(Zeroizing<String>);

pub(crate) struct DesktopDatabaseRuntime {
    pub(crate) runtime_url: SecretString,
    pub(crate) jwt_secret: SecretString,
    pub(crate) port: u16,
    #[cfg(windows)]
    pub(crate) parallel_ms: u128,
    #[cfg(windows)]
    pub(crate) migration_ms: u128,
    #[cfg(windows)]
    pub(crate) needs_migrations: bool,
}

impl SecretString {
    #[cfg(any(windows, test))]
    pub(crate) fn new(value: String) -> Self {
        Self(Zeroizing::new(value))
    }

    pub(crate) fn expose(&self) -> &str {
        self.0.as_str()
    }
}

impl std::fmt::Debug for SecretString {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("[REDACTED]")
    }
}

impl SupervisorConfig {
    pub fn validate(&self) -> Result<(), String> {
        if !self.health_address.ip().is_loopback() {
            return Err("The backend health endpoint must use a loopback address".into());
        }
        if self.executable.as_os_str().is_empty() || self.working_directory.as_os_str().is_empty() {
            return Err("Backend executable and working directory are required".into());
        }
        if self.database_url.is_some() != self.postgres_port.is_some() {
            return Err(
                "Desktop PostgreSQL URL and persisted port must be configured together".into(),
            );
        }
        if self.database_url.is_some() != self.jwt_secret.is_some() {
            return Err(
                "Desktop backend secrets must be configured together with PostgreSQL".into(),
            );
        }
        if let Some(port) = self.postgres_port {
            if port < 1024 || self.expected_database_id.as_deref() != Some("posengine") {
                return Err("Desktop PostgreSQL configuration is invalid".into());
            }
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SupervisorState {
    Starting,
    Ready,
    BackendUnavailable,
    Stopping,
    Stopped,
    UnexpectedExit,
    Interrupted,
}

#[derive(Serialize)]
struct JournalEntry<'a> {
    timestamp: String,
    state: SupervisorState,
    process_id: Option<u32>,
    detail: &'a str,
}

#[derive(serde::Deserialize)]
struct PreviousEntry {
    state: SupervisorState,
}

pub struct SupervisorHandle {
    stop: Sender<()>,
    worker: Mutex<Option<JoinHandle<()>>>,
    state: Arc<Mutex<SupervisorState>>,
}

impl SupervisorHandle {
    pub fn start(config: SupervisorConfig) -> Result<Self, String> {
        config.validate()?;
        if !cfg!(test) && !config.skip_node_version_check {
            validate_node_runtime(&config.executable)?;
        }
        fs::create_dir_all(&config.state_directory)
            .map_err(|error| format!("Cannot create supervisor state directory: {error}"))?;
        secure_directory(&config.state_directory)?;
        let lock = acquire_lock(&config.state_directory.join("supervisor.lock"))?;
        let journal = config.state_directory.join("supervisor.jsonl");
        recover_interrupted(&journal)?;

        let initial_state = Arc::new(Mutex::new(SupervisorState::Starting));
        let state_for_worker = Arc::clone(&initial_state);
        let (stop, stop_receiver) = mpsc::channel();
        let worker = thread::Builder::new()
            .name("posengine-backend-supervisor".into())
            .spawn(move || run_supervisor(config, journal, lock, stop_receiver, state_for_worker))
            .map_err(|error| format!("Cannot start supervisor thread: {error}"))?;

        Ok(Self {
            stop,
            worker: Mutex::new(Some(worker)),
            state: initial_state,
        })
    }

    pub fn state(&self) -> SupervisorState {
        *self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn state_handle(&self) -> Arc<Mutex<SupervisorState>> {
        Arc::clone(&self.state)
    }

    pub fn wait_for_state_ready(
        state: &Arc<Mutex<SupervisorState>>,
        timeout: Duration,
    ) -> Result<(), String> {
        let deadline = Instant::now() + timeout;
        loop {
            let current = *state.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            match current {
                SupervisorState::Ready => return Ok(()),
                SupervisorState::BackendUnavailable
                | SupervisorState::UnexpectedExit
                | SupervisorState::Interrupted
                | SupervisorState::Stopping
                | SupervisorState::Stopped => {
                    return Err(
                        "NestJS did not pass its process and PostgreSQL health checks.".into(),
                    );
                }
                SupervisorState::Starting => {}
            }
            if Instant::now() >= deadline {
                return Err("NestJS did not become healthy before the startup deadline.".into());
            }
            thread::sleep(Duration::from_millis(50));
        }
    }

    pub fn wait_until_ready(&self, timeout: Duration) -> Result<(), String> {
        Self::wait_for_state_ready(&self.state, timeout)
    }

    pub fn shutdown(&self) {
        let _ = self.stop.send(());
        let mut worker_guard = self
            .worker
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(worker) = worker_guard.take() {
            let _ = worker.join();
        }
    }
}

impl Drop for SupervisorHandle {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn run_supervisor(
    config: SupervisorConfig,
    journal: PathBuf,
    _lock: File,
    stop: Receiver<()>,
    state: Arc<Mutex<SupervisorState>>,
) {
    loop {
        if stop.try_recv().is_ok() {
            write_state(
                &journal,
                &state,
                SupervisorState::Stopping,
                None,
                "shutdown requested",
            );
            write_state(
                &journal,
                &state,
                SupervisorState::Stopped,
                None,
                "supervisor stopped",
            );
            return;
        }

        if !write_state(
            &journal,
            &state,
            SupervisorState::Starting,
            None,
            "starting backend",
        ) {
            return;
        }
        let mut child = match start_child(&config) {
            Ok(child) => child,
            Err(_) => {
                if !write_state(
                    &journal,
                    &state,
                    SupervisorState::BackendUnavailable,
                    None,
                    "backend process could not be started",
                ) {
                    return;
                }
                if wait_for_stop(&stop, config.restart_delay) {
                    write_state(
                        &journal,
                        &state,
                        SupervisorState::Stopped,
                        None,
                        "supervisor stopped",
                    );
                    return;
                }
                continue;
            }
        };
        let pid = Some(child.id());
        let expected_database_id = config.expected_database_id.as_deref();
        match wait_until_ready(&config, &mut child, &stop, expected_database_id) {
            WaitOutcome::Stopped => {
                orderly_shutdown(&mut child, &journal, &state, pid);
                return;
            }
            WaitOutcome::Exited => {
                if !write_state(
                    &journal,
                    &state,
                    SupervisorState::UnexpectedExit,
                    pid,
                    "backend exited before becoming ready",
                ) {
                    return;
                }
                if wait_for_stop(&stop, config.restart_delay) {
                    write_state(
                        &journal,
                        &state,
                        SupervisorState::Stopped,
                        None,
                        "supervisor stopped",
                    );
                    return;
                }
                continue;
            }
            WaitOutcome::Ready => {
                if !write_state(
                    &journal,
                    &state,
                    SupervisorState::Ready,
                    pid,
                    "backend health check passed",
                ) {
                    stop_owned_child(&mut child);
                    return;
                }
            }
            WaitOutcome::TimedOut => {
                stop_owned_child(&mut child);
                if !write_state(
                    &journal,
                    &state,
                    SupervisorState::BackendUnavailable,
                    pid,
                    "backend did not become healthy before timeout",
                ) {
                    return;
                }
                if wait_for_stop(&stop, config.restart_delay) {
                    write_state(
                        &journal,
                        &state,
                        SupervisorState::Stopped,
                        None,
                        "supervisor stopped",
                    );
                    return;
                }
                continue;
            }
        }

        loop {
            if stop.try_recv().is_ok() {
                orderly_shutdown(&mut child, &journal, &state, pid);
                return;
            }
            match child.try_wait() {
                Ok(Some(_)) => {
                    if !write_state(
                        &journal,
                        &state,
                        SupervisorState::UnexpectedExit,
                        pid,
                        "backend exited unexpectedly",
                    ) {
                        return;
                    }
                    break;
                }
                Ok(None) => thread::sleep(MONITOR_INTERVAL),
                Err(_) => {
                    write_state(
                        &journal,
                        &state,
                        SupervisorState::BackendUnavailable,
                        pid,
                        "backend process status could not be read",
                    );
                    stop_owned_child(&mut child);
                    break;
                }
            }
        }
        if wait_for_stop(&stop, config.restart_delay) {
            write_state(
                &journal,
                &state,
                SupervisorState::Stopped,
                None,
                "supervisor stopped",
            );
            return;
        }
    }
}

enum WaitOutcome {
    Ready,
    TimedOut,
    Exited,
    Stopped,
}

fn wait_until_ready(
    config: &SupervisorConfig,
    child: &mut Child,
    stop: &Receiver<()>,
    expected_database_id: Option<&str>,
) -> WaitOutcome {
    let deadline = Instant::now() + config.startup_timeout;
    loop {
        if stop.try_recv().is_ok() {
            return WaitOutcome::Stopped;
        }
        if child.try_wait().ok().flatten().is_some() {
            return WaitOutcome::Exited;
        }
        if is_backend_healthy(config.health_address, child.id(), expected_database_id) {
            return WaitOutcome::Ready;
        }
        if Instant::now() >= deadline {
            return WaitOutcome::TimedOut;
        }
        thread::sleep(MONITOR_INTERVAL);
    }
}

fn start_child(config: &SupervisorConfig) -> Result<Child, std::io::Error> {
    let (stdout, stderr) = child_log_stdio(&config.state_directory)?;
    let mut command = Command::new(&config.executable);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let data_root = config
        .state_directory
        .parent()
        .unwrap_or(&config.state_directory);
    let is_desktop_installation = config.database_url.is_some();
    command
        .args(&config.arguments)
        .current_dir(&config.working_directory)
        .env_clear()
        .env("POSENGINE_SUPERVISED", "1")
        .env("POSENGINE_SUPERVISOR_STATE_DIR", &config.state_directory)
        .env("POSENGINE_UPLOADS_DIR", data_root.join("uploads"))
        .env("CACHE_DIR", data_root.join("prisma-cache"))
        .env("NODE_COMPILE_CACHE", data_root.join("node-compile-cache"))
        .env("HOST", "127.0.0.1")
        .env("PORT", config.health_address.port().to_string())
        .env("BUSINESS_TIME_ZONE", "America/Asuncion")
        .stdin(Stdio::piped())
        .stdout(stdout)
        .stderr(stderr);

    if is_desktop_installation {
        command
            .env("POSENGINE_DESKTOP_INSTALLATION", "1")
            .env("NODE_ENV", "production")
            .env("CORS_ORIGIN", "http://tauri.localhost,tauri://localhost");
    } else {
        command.env("NODE_ENV", "development").env(
            "CORS_ORIGIN",
            "http://127.0.0.1:3000,http://localhost:3000,http://tauri.localhost,tauri://localhost",
        );
    }

    if let (Some(database_url), Some(postgres_port)) = (&config.database_url, config.postgres_port)
    {
        command
            .env("DATABASE_URL", database_url.expose())
            .env("POSENGINE_EXPECTED_DATABASE_NAME", "posengine")
            .env("POSENGINE_EXPECTED_DATABASE_ROLE", "posengine_runtime")
            .env("POSENGINE_EXPECTED_POSTGRES_PORT", postgres_port.to_string());
    }
    if let Some(jwt_secret) = &config.jwt_secret {
        command.env("JWT_SECRET", jwt_secret.expose());
    }
    copy_os_env(&mut command, "PATH");
    for key in [
        "HOME",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "TEMP",
        "TMP",
        "SystemRoot",
    ] {
        copy_os_env(&mut command, key);
    }
    #[cfg(test)]
    command.env("POSENGINE_TEST_CHILD", "1");
    #[cfg(test)]
    if config.jwt_secret.is_some() {
        command.env("POSENGINE_TEST_EXPECT_SECRETS", "1");
    }
    command.spawn()
}

fn copy_os_env(command: &mut Command, key: &str) {
    if let Some(value) = std::env::var_os(key) {
        command.env(key, value);
    }
}

fn is_backend_healthy(
    address: SocketAddr,
    expected_process_id: u32,
    expected_database_id: Option<&str>,
) -> bool {
    let Ok(mut stream) = TcpStream::connect_timeout(&address, HEALTH_TIMEOUT) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(HEALTH_TIMEOUT));
    if stream
        .write_all(b"GET /health HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n")
        .is_err()
    {
        return false;
    }
    let mut reader = BufReader::new(stream);
    let mut status_line = String::new();
    if reader.read_line(&mut status_line).is_err() {
        return false;
    }
    if !status_line.starts_with("HTTP/1.1 200") && !status_line.starts_with("HTTP/1.0 200") {
        return false;
    }
    let mut content_length = None;
    loop {
        let mut header = String::new();
        if reader.read_line(&mut header).is_err() {
            return false;
        }
        if header == "\r\n" || header.is_empty() {
            break;
        }
        if let Some((name, value)) = header.split_once(':') {
            if name.eq_ignore_ascii_case("content-length") {
                content_length = value.trim().parse::<usize>().ok();
            }
        }
    }
    let Some(content_length) = content_length.filter(|length| *length > 0 && *length <= 16 * 1024)
    else {
        return false;
    };
    let mut body = vec![0; content_length];
    if reader.read_exact(&mut body).is_err() {
        return false;
    }
    let Ok(payload) = serde_json::from_slice::<serde_json::Value>(&body) else {
        return false;
    };
    payload["status"].as_str() == Some("ok")
        && payload["processId"].as_u64() == Some(u64::from(expected_process_id))
        && payload["databaseName"]
            .as_str()
            .is_some_and(|database_name| {
                !database_name.trim().is_empty()
                    && expected_database_id.is_none_or(|expected| database_name == expected)
            })
}

fn child_log_stdio(state_directory: &Path) -> Result<(Stdio, Stdio), std::io::Error> {
    let log_path = state_directory.join(CHILD_LOG_FILENAME);
    if fs::metadata(&log_path)
        .map(|metadata| metadata.len() > MAX_CHILD_LOG_BYTES)
        .unwrap_or(false)
    {
        let previous = state_directory.join(PREVIOUS_CHILD_LOG_FILENAME);
        let _ = fs::remove_file(&previous);
        fs::rename(&log_path, previous)?;
    }

    let mut options = OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let log = options.open(&log_path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&log_path, fs::Permissions::from_mode(0o600))?;
    }
    let stderr = log.try_clone()?;
    Ok((Stdio::from(log), Stdio::from(stderr)))
}

pub(crate) fn append_startup_log(state_directory: &Path, line: &str) {
    if fs::create_dir_all(state_directory).is_err() {
        return;
    }
    let log_path = state_directory.join(STARTUP_LOG_FILENAME);
    if fs::metadata(&log_path)
        .map(|metadata| metadata.len() > MAX_STARTUP_LOG_BYTES)
        .unwrap_or(false)
    {
        let previous = state_directory.join(PREVIOUS_STARTUP_LOG_FILENAME);
        let _ = fs::remove_file(&previous);
        let _ = fs::rename(&log_path, previous);
    }
    let mut options = OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    if let Ok(mut file) = options.open(&log_path) {
        let _ = writeln!(file, "[{}] {line}", timestamp());
    }
}

pub(crate) fn validate_node_runtime(executable: &Path) -> Result<(), String> {
    let mut command = Command::new(executable);
    command.arg("--version");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let output = command
        .output()
        .map_err(|error| format!("Cannot execute Node runtime: {error}"))?;
    if !output.status.success() {
        return Err("Node runtime version check failed".into());
    }
    let version = String::from_utf8_lossy(&output.stdout);
    let Some((major, minor)) = parse_node_major_minor(version.trim()) else {
        return Err("Node runtime returned an invalid version".into());
    };
    let supported = (major == 20 && minor >= 19) || (major == 22 && minor >= 12) || major >= 24;
    if !supported {
        return Err(format!(
            "Unsupported Node runtime {major}.{minor}; Prisma 7 requires Node ^20.19, ^22.12, or >=24"
        ));
    }
    Ok(())
}

fn parse_node_major_minor(version: &str) -> Option<(u32, u32)> {
    let version = version.strip_prefix('v').unwrap_or(version);
    let mut parts = version.split('.');
    Some((parts.next()?.parse().ok()?, parts.next()?.parse().ok()?))
}

fn orderly_shutdown(
    child: &mut Child,
    journal: &Path,
    state: &Arc<Mutex<SupervisorState>>,
    pid: Option<u32>,
) {
    write_state(
        journal,
        state,
        SupervisorState::Stopping,
        pid,
        "requesting orderly NestJS shutdown",
    );
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(SHUTDOWN_MESSAGE);
        let _ = stdin.flush();
    }
    let deadline = Instant::now() + CHILD_SHUTDOWN_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => {
                write_state(
                    journal,
                    state,
                    SupervisorState::Stopped,
                    pid,
                    "backend released its resources and stopped",
                );
                return;
            }
            Ok(None) if Instant::now() < deadline => thread::sleep(MONITOR_INTERVAL),
            _ => break,
        }
    }
    stop_owned_child(child);
    write_state(
        journal,
        state,
        SupervisorState::Stopped,
        pid,
        "owned backend forced closed after shutdown timeout",
    );
}

fn stop_owned_child(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

fn wait_for_stop(stop: &Receiver<()>, duration: Duration) -> bool {
    matches!(
        stop.recv_timeout(duration),
        Ok(()) | Err(RecvTimeoutError::Disconnected)
    )
}

fn write_state(
    journal: &Path,
    current: &Arc<Mutex<SupervisorState>>,
    next: SupervisorState,
    process_id: Option<u32>,
    detail: &str,
) -> bool {
    let Ok(mut file) = OpenOptions::new().create(true).append(true).open(journal) else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if file
            .set_permissions(fs::Permissions::from_mode(0o600))
            .is_err()
        {
            return false;
        }
    }
    let entry = JournalEntry {
        timestamp: timestamp(),
        state: next,
        process_id,
        detail,
    };
    if serde_json::to_writer(&mut file, &entry).is_err()
        || file.write_all(b"\n").is_err()
        || file.sync_all().is_err()
    {
        return false;
    }
    if let Ok(mut state) = current.lock() {
        *state = next;
    }
    true
}

fn recover_interrupted(journal: &Path) -> Result<(), String> {
    let previous = fs::read_to_string(journal).ok().and_then(|contents| {
        contents
            .lines()
            .rev()
            .find_map(|line| serde_json::from_str::<PreviousEntry>(line).ok())
    });
    if matches!(
        previous.map(|entry| entry.state),
        Some(
            SupervisorState::Starting
                | SupervisorState::Ready
                | SupervisorState::Stopping
                | SupervisorState::BackendUnavailable
        )
    ) {
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(journal)
            .map_err(|error| format!("Cannot recover supervisor journal: {error}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(fs::Permissions::from_mode(0o600))
                .map_err(|error| format!("Cannot secure supervisor journal: {error}"))?;
        }
        let entry = JournalEntry {
            timestamp: timestamp(),
            state: SupervisorState::Interrupted,
            process_id: None,
            detail: "previous supervisor ended without a terminal state",
        };
        serde_json::to_writer(&mut file, &entry)
            .map_err(|error| format!("Cannot recover supervisor journal: {error}"))?;
        file.write_all(b"\n")
            .and_then(|_| file.sync_all())
            .map_err(|error| format!("Cannot durably recover supervisor journal: {error}"))?;
    }
    Ok(())
}

fn acquire_lock(path: &Path) -> Result<File, String> {
    let mut options = OpenOptions::new();
    options.create(true).read(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let file = options
        .open(path)
        .map_err(|error| format!("Cannot open supervisor lock: {error}"))?;
    file.try_lock().map_err(|error| match error {
        std::fs::TryLockError::WouldBlock => {
            "Another PosEngine process supervisor is already active".to_string()
        }
        std::fs::TryLockError::Error(error) => format!("Cannot lock supervisor state: {error}"),
    })?;
    Ok(file)
}

fn verify_private_file_permissions(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let metadata = fs::metadata(path)
            .map_err(|error| format!("Cannot inspect supervisor file permissions: {error}"))?;
        if metadata.permissions().mode() & 0o077 != 0 {
            return Err("Supervisor file permissions are broader than owner-only".into());
        }
    }
    #[cfg(windows)]
    verify_windows_private_acl(path)?;
    Ok(())
}

#[cfg(windows)]
fn verify_windows_private_acl(path: &Path) -> Result<(), String> {
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, LocalFree};
    use windows_sys::Win32::Security::Authorization::{GetNamedSecurityInfoW, SE_FILE_OBJECT};
    use windows_sys::Win32::Security::{
        ACCESS_ALLOWED_ACE, ACL, ACL_SIZE_INFORMATION, AclSizeInformation, CreateWellKnownSid,
        DACL_SECURITY_INFORMATION, EqualSid, GetAce, GetAclInformation, GetSecurityDescriptorDacl,
        GetTokenInformation, OWNER_SECURITY_INFORMATION, TOKEN_QUERY, TOKEN_USER,
        WinBuiltinAdministratorsSid, WinLocalSystemSid,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    struct LocalAllocation(*mut c_void);
    impl Drop for LocalAllocation {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { LocalFree(self.0) };
            }
        }
    }
    struct TokenHandle(HANDLE);
    impl Drop for TokenHandle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CloseHandle(self.0) };
            }
        }
    }

    let mut token: HANDLE = std::ptr::null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return Err("Cannot inspect the current Windows user token".into());
    }
    let token = TokenHandle(token);
    let mut token_bytes = 0_u32;
    unsafe {
        GetTokenInformation(token.0, 1, std::ptr::null_mut(), 0, &mut token_bytes);
    }
    if token_bytes < size_of::<TOKEN_USER>() as u32 {
        return Err("Cannot determine the current Windows user SID".into());
    }
    let mut token_buffer = vec![0_u8; token_bytes as usize];
    if unsafe {
        GetTokenInformation(
            token.0,
            1,
            token_buffer.as_mut_ptr().cast(),
            token_bytes,
            &mut token_bytes,
        )
    } == 0
    {
        return Err("Cannot read the current Windows user SID".into());
    }
    let user_sid = unsafe { (*token_buffer.as_ptr().cast::<TOKEN_USER>()).User.Sid };

    let mut system_sid = vec![0_u8; 68];
    let mut system_sid_length = system_sid.len() as u32;
    if unsafe {
        CreateWellKnownSid(
            WinLocalSystemSid,
            std::ptr::null_mut(),
            system_sid.as_mut_ptr().cast(),
            &mut system_sid_length,
        )
    } == 0
    {
        return Err("Cannot resolve the Windows SYSTEM SID".into());
    }
    let mut admins_sid = vec![0_u8; 68];
    let mut admins_sid_length = admins_sid.len() as u32;
    if unsafe {
        CreateWellKnownSid(
            WinBuiltinAdministratorsSid,
            std::ptr::null_mut(),
            admins_sid.as_mut_ptr().cast(),
            &mut admins_sid_length,
        )
    } == 0
    {
        return Err("Cannot resolve the Windows Administrators SID".into());
    }

    let wide_path: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut owner = std::ptr::null_mut();
    let mut dacl: *mut ACL = std::ptr::null_mut();
    let mut descriptor = std::ptr::null_mut();
    let status = unsafe {
        GetNamedSecurityInfoW(
            wide_path.as_ptr(),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            &mut owner,
            std::ptr::null_mut(),
            &mut dacl,
            std::ptr::null_mut(),
            &mut descriptor,
        )
    };
    if status != 0 || descriptor.is_null() {
        return Err(format!("Cannot inspect Windows ACL (error {status})"));
    }
    let _descriptor = LocalAllocation(descriptor.cast());
    if owner.is_null() {
        return Err("Supervisor state has no Windows ACL owner".into());
    }
    let owner_is_allowed = unsafe {
        EqualSid(owner, user_sid) != 0
            || EqualSid(owner, system_sid.as_mut_ptr().cast()) != 0
            || EqualSid(owner, admins_sid.as_mut_ptr().cast()) != 0
    };
    if !owner_is_allowed {
        return Err(
            "Supervisor state file is not owned by the current user or a trusted system principal"
                .into(),
        );
    }

    let mut dacl_present = 0;
    let mut dacl_defaulted = 0;
    if unsafe {
        GetSecurityDescriptorDacl(
            descriptor,
            &mut dacl_present,
            &mut dacl,
            &mut dacl_defaulted,
        )
    } == 0
        || dacl_present == 0
        || dacl.is_null()
    {
        return Err("Supervisor state has a missing or unrestricted Windows DACL".into());
    }
    let mut acl_size = ACL_SIZE_INFORMATION::default();
    if unsafe {
        GetAclInformation(
            dacl,
            (&mut acl_size as *mut ACL_SIZE_INFORMATION).cast(),
            size_of::<ACL_SIZE_INFORMATION>() as u32,
            AclSizeInformation,
        )
    } == 0
    {
        return Err("Cannot inspect Windows DACL entries".into());
    }
    for index in 0..acl_size.AceCount {
        let mut ace = std::ptr::null_mut();
        if unsafe { GetAce(dacl, index, &mut ace) } == 0 || ace.is_null() {
            return Err("Cannot read a Windows DACL entry".into());
        }
        let ace_type = unsafe { *ace.cast::<u8>() };
        match ace_type {
            0 => {
                let allowed = unsafe { &*ace.cast::<ACCESS_ALLOWED_ACE>() };
                let trustee = std::ptr::addr_of!(allowed.SidStart)
                    .cast_mut()
                    .cast::<c_void>();
                let principal_allowed = unsafe {
                    EqualSid(trustee, user_sid) != 0
                        || EqualSid(trustee, system_sid.as_mut_ptr().cast()) != 0
                        || EqualSid(trustee, admins_sid.as_mut_ptr().cast()) != 0
                };
                if !principal_allowed {
                    return Err(
                        "Windows DACL grants supervisor state access to an untrusted principal"
                            .into(),
                    );
                }
            }
            1 | 2 | 3 | 17 => {}
            _ => return Err("Supervisor state has an unsupported Windows ACL entry".into()),
        }
    }
    Ok(())
}

pub(crate) fn secure_directory(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))
            .map_err(|error| format!("Cannot secure supervisor state directory: {error}"))?;
        verify_private_file_permissions(path)
    }
    #[cfg(windows)]
    {
        secure_windows_private_acl(path)?;
        verify_private_file_permissions(path)?;

        let mut pending = vec![path.to_path_buf()];
        while let Some(directory) = pending.pop() {
            for entry in fs::read_dir(&directory)
                .map_err(|error| format!("Cannot enumerate supervisor state directory: {error}"))?
            {
                let entry = entry
                    .map_err(|error| format!("Cannot inspect supervisor state entry: {error}"))?;
                let file_type = entry
                    .file_type()
                    .map_err(|error| format!("Cannot inspect supervisor state entry: {error}"))?;
                if file_type.is_symlink() {
                    return Err("Supervisor state directory contains a symbolic link".into());
                }
                if file_type.is_dir() {
                    secure_windows_private_acl(&entry.path())?;
                    verify_private_file_permissions(&entry.path())?;
                    pending.push(entry.path());
                } else if file_type.is_file() {
                    secure_windows_private_acl(&entry.path())?;
                    verify_private_file_permissions(&entry.path())?;
                }
            }
        }
        Ok(())
    }
}

#[cfg(windows)]
pub(crate) fn append_private_diagnostic(path: &Path, contents: &str) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "Private diagnostic file has no parent directory".to_string())?;
    fs::create_dir_all(parent)
        .map_err(|error| format!("Cannot create private diagnostic directory: {error}"))?;
    secure_directory(parent)?;
    if path.exists() {
        verify_private_file_permissions(path)?;
    }
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|error| format!("Cannot open private diagnostic file: {error}"))?;
    verify_private_file_permissions(path)?;
    file.write_all(contents.as_bytes())
        .and_then(|_| file.sync_all())
        .map_err(|error| format!("Cannot persist private diagnostic file: {error}"))
}

#[cfg(windows)]
fn secure_windows_private_acl(path: &Path) -> Result<(), String> {
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, LocalFree};
    use windows_sys::Win32::Security::Authorization::{
        EXPLICIT_ACCESS_W, SE_FILE_OBJECT, SET_ACCESS, SetEntriesInAclW, SetNamedSecurityInfoW,
        TRUSTEE_IS_SID, TRUSTEE_IS_USER,
    };
    use windows_sys::Win32::Security::{
        ACL, CreateWellKnownSid, DACL_SECURITY_INFORMATION, GetTokenInformation,
        PROTECTED_DACL_SECURITY_INFORMATION, SUB_CONTAINERS_AND_OBJECTS_INHERIT, TOKEN_QUERY,
        TOKEN_USER, WinBuiltinAdministratorsSid, WinLocalSystemSid,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    struct LocalAllocation(*mut c_void);
    impl Drop for LocalAllocation {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { LocalFree(self.0) };
            }
        }
    }
    struct TokenHandle(HANDLE);
    impl Drop for TokenHandle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CloseHandle(self.0) };
            }
        }
    }

    let mut token: HANDLE = std::ptr::null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return Err("Cannot inspect the current Windows user token".into());
    }
    let token = TokenHandle(token);
    let mut token_bytes = 0_u32;
    unsafe { GetTokenInformation(token.0, 1, std::ptr::null_mut(), 0, &mut token_bytes) };
    if token_bytes < size_of::<TOKEN_USER>() as u32 {
        return Err("Cannot determine the current Windows user SID".into());
    }
    let mut token_buffer = vec![0_u8; token_bytes as usize];
    if unsafe {
        GetTokenInformation(
            token.0,
            1,
            token_buffer.as_mut_ptr().cast(),
            token_bytes,
            &mut token_bytes,
        )
    } == 0
    {
        return Err("Cannot read the current Windows user SID".into());
    }
    let user_sid = unsafe { (*token_buffer.as_ptr().cast::<TOKEN_USER>()).User.Sid };

    let mut system_sid = vec![0_u8; 68];
    let mut system_sid_length = system_sid.len() as u32;
    if unsafe {
        CreateWellKnownSid(
            WinLocalSystemSid,
            std::ptr::null_mut(),
            system_sid.as_mut_ptr().cast(),
            &mut system_sid_length,
        )
    } == 0
    {
        return Err("Cannot resolve the Windows SYSTEM SID".into());
    }
    let mut admins_sid = vec![0_u8; 68];
    let mut admins_sid_length = admins_sid.len() as u32;
    if unsafe {
        CreateWellKnownSid(
            WinBuiltinAdministratorsSid,
            std::ptr::null_mut(),
            admins_sid.as_mut_ptr().cast(),
            &mut admins_sid_length,
        )
    } == 0
    {
        return Err("Cannot resolve the Windows Administrators SID".into());
    }

    let mut entries = [EXPLICIT_ACCESS_W::default(); 3];
    for (entry, sid) in entries.iter_mut().zip([
        user_sid,
        system_sid.as_mut_ptr().cast(),
        admins_sid.as_mut_ptr().cast(),
    ]) {
        entry.grfAccessPermissions = 0x001F_01FF; // FILE_ALL_ACCESS
        entry.grfAccessMode = SET_ACCESS;
        entry.grfInheritance = SUB_CONTAINERS_AND_OBJECTS_INHERIT;
        entry.Trustee.TrusteeForm = TRUSTEE_IS_SID;
        entry.Trustee.TrusteeType = TRUSTEE_IS_USER;
        entry.Trustee.ptstrName = sid.cast();
    }
    let mut acl: *mut ACL = std::ptr::null_mut();
    let acl_status = unsafe {
        SetEntriesInAclW(
            entries.len() as u32,
            entries.as_ptr(),
            std::ptr::null(),
            &mut acl,
        )
    };
    if acl_status != 0 || acl.is_null() {
        return Err(format!(
            "Cannot create a private Windows DACL (error {acl_status})"
        ));
    }
    let _acl = LocalAllocation(acl.cast());
    let wide_path: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let status = unsafe {
        SetNamedSecurityInfoW(
            wide_path.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            acl,
            std::ptr::null_mut(),
        )
    };
    if status != 0 {
        return Err(format!(
            "Cannot secure supervisor state directory ACL (error {status})"
        ));
    }
    Ok(())
}

fn timestamp() -> String {
    let elapsed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    format!("{}.{:03}Z", elapsed.as_secs(), elapsed.subsec_millis())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::sync::Barrier;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static TEST_ID: AtomicUsize = AtomicUsize::new(0);

    pub(crate) fn temp_dir() -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "posengine-supervisor-test-{}-{}",
            std::process::id(),
            TEST_ID.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        secure_directory(&path).unwrap();
        path
    }

    pub(crate) fn config(state_directory: PathBuf, health_address: SocketAddr) -> SupervisorConfig {
        SupervisorConfig {
            executable: std::env::current_exe().unwrap(),
            arguments: vec![
                "--exact".into(),
                "supervisor::tests::child_probe".into(),
                "--nocapture".into(),
            ],
            working_directory: std::env::current_dir().unwrap(),
            state_directory,
            health_address,
            startup_timeout: Duration::from_secs(2),
            restart_delay: Duration::from_millis(50),
            skip_node_version_check: false,
            database_url: None,
            jwt_secret: None,
            expected_database_id: None,
            postgres_port: None,
        }
    }

    #[test]
    fn child_probe() {
        if std::env::var_os("POSENGINE_TEST_CHILD").is_none() {
            return;
        }
        let port: u16 = std::env::var("PORT").unwrap().parse().unwrap();
        if std::env::var_os("POSENGINE_TEST_EXPECT_SECRETS").is_some() {
            assert_eq!(
                std::env::var("DATABASE_URL").unwrap(),
                "postgresql://posengine_runtime:synthetic@127.0.0.1:5432/posengine"
            );
            assert_eq!(std::env::var("JWT_SECRET").unwrap(), "a".repeat(96));
            assert_eq!(
                std::env::var("POSENGINE_EXPECTED_DATABASE_NAME").unwrap(),
                "posengine"
            );
            assert_eq!(
                std::env::var("POSENGINE_EXPECTED_DATABASE_ROLE").unwrap(),
                "posengine_runtime"
            );
        }
        let state_dir = std::env::var_os("POSENGINE_SUPERVISOR_STATE_DIR").map(PathBuf::from);
        let ignore_shutdown = std::env::var_os("POSENGINE_TEST_IGNORE_SHUTDOWN").is_some()
            || state_dir
                .as_ref()
                .is_some_and(|dir| dir.join("test-ignore-shutdown").is_file());
        let shutdown_delay_ms: u64 = std::env::var("POSENGINE_TEST_SHUTDOWN_DELAY_MS")
            .ok()
            .and_then(|value| value.parse().ok())
            .or_else(|| {
                state_dir
                    .as_ref()
                    .and_then(|dir| fs::read_to_string(dir.join("test-shutdown-delay-ms")).ok())
                    .and_then(|value| value.trim().parse().ok())
            })
            .unwrap_or(0);

        let listener = TcpListener::bind(("127.0.0.1", port)).unwrap();
        let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let stop_reader = Arc::clone(&stop);
        thread::spawn(move || {
            let mut reader = BufReader::new(std::io::stdin());
            let mut line = String::new();
            loop {
                line.clear();
                match reader.read_line(&mut line) {
                    Ok(0) | Err(_) => {
                        if !ignore_shutdown {
                            if shutdown_delay_ms > 0 {
                                thread::sleep(Duration::from_millis(shutdown_delay_ms));
                            }
                            stop_reader.store(true, Ordering::SeqCst);
                        }
                        break;
                    }
                    Ok(_) => {
                        if !ignore_shutdown && line.trim() == "POSENGINE_SHUTDOWN" {
                            if shutdown_delay_ms > 0 {
                                thread::sleep(Duration::from_millis(shutdown_delay_ms));
                            }
                            stop_reader.store(true, Ordering::SeqCst);
                            break;
                        }
                    }
                }
            }
        });
        listener.set_nonblocking(true).unwrap();
        let pid = std::process::id();
        while !stop.load(Ordering::SeqCst) {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    let mut req = [0; 256];
                    let _ = stream.read(&mut req);
                    let body = format!(
                        "{{\"status\":\"ok\",\"processId\":{pid},\"databaseName\":\"posengine\"}}"
                    );
                    let res = format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(res.as_bytes());
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(20));
                }
                Err(_) => break,
            }
        }
    }

    #[test]
    fn passes_runtime_secrets_only_to_the_supervised_backend_process() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        drop(listener);
        let directory = temp_dir();
        let mut configuration = config(directory.clone(), address);
        configuration.database_url = Some(SecretString::new(
            "postgresql://posengine_runtime:synthetic@127.0.0.1:5432/posengine".into(),
        ));
        configuration.postgres_port = Some(5432);
        configuration.expected_database_id = Some("posengine".into());
        configuration.jwt_secret = Some(SecretString::new("a".repeat(96)));

        let supervisor = SupervisorHandle::start(configuration).unwrap();
        assert!(supervisor.wait_until_ready(Duration::from_secs(3)).is_ok());
        supervisor.shutdown();
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn shutdown_releases_child_port_and_is_idempotent() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        drop(listener);
        let directory = temp_dir();
        let supervisor = SupervisorHandle::start(config(directory.clone(), address)).unwrap();
        assert!(supervisor.wait_until_ready(Duration::from_secs(3)).is_ok());

        supervisor.shutdown();
        assert_eq!(supervisor.state(), SupervisorState::Stopped);
        assert!(
            TcpListener::bind(address).is_ok(),
            "child port should be released immediately after shutdown"
        );

        supervisor.shutdown();
        assert_eq!(supervisor.state(), SupervisorState::Stopped);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn concurrent_shutdown_waits_until_child_exits() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        drop(listener);
        let directory = temp_dir();
        fs::write(directory.join("test-shutdown-delay-ms"), "300").unwrap();
        secure_directory(&directory).unwrap();

        let supervisor = Arc::new(SupervisorHandle::start(config(directory.clone(), address)).unwrap());
        assert!(supervisor.wait_until_ready(Duration::from_secs(3)).is_ok());

        let barrier = Arc::new(Barrier::new(2));
        let port_check_lock = Arc::new(Mutex::new(()));
        let mut threads = Vec::new();
        for _ in 0..2 {
            let supervisor = Arc::clone(&supervisor);
            let barrier = Arc::clone(&barrier);
            let port_check_lock = Arc::clone(&port_check_lock);
            threads.push(thread::spawn(move || {
                barrier.wait();
                let started = Instant::now();
                supervisor.shutdown();
                let elapsed = started.elapsed();
                assert_eq!(supervisor.state(), SupervisorState::Stopped);
                assert!(
                    elapsed >= Duration::from_millis(250),
                    "shutdown returned too early ({elapsed:?}); concurrent caller must wait for child exit"
                );
                let _guard = port_check_lock.lock().unwrap();
                assert!(
                    TcpListener::bind(address).is_ok(),
                    "port still bound when concurrent shutdown returned"
                );
            }));
        }
        for handle in threads {
            handle.join().unwrap();
        }
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn stop_owned_child_terminates_unresponsive_child_and_releases_port() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        drop(listener);

        let mut child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "supervisor::tests::child_probe",
                "--nocapture",
            ])
            .env("POSENGINE_TEST_CHILD", "1")
            .env("POSENGINE_TEST_IGNORE_SHUTDOWN", "1")
            .env("PORT", address.port().to_string())
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();

        let deadline = Instant::now() + Duration::from_secs(3);
        let mut healthy = false;
        while Instant::now() < deadline {
            if is_backend_healthy(address, child.id(), None) {
                healthy = true;
                break;
            }
            thread::sleep(Duration::from_millis(50));
        }
        assert!(healthy, "unresponsive probe child never became healthy");

        stop_owned_child(&mut child);
        assert!(
            matches!(child.try_wait(), Ok(Some(_))),
            "stop_owned_child did not wait for child termination"
        );
        assert!(
            TcpListener::bind(address).is_ok(),
            "stop_owned_child did not release child port"
        );
    }

    #[test]
    fn health_check_rejects_unavailable_endpoint() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        drop(listener);
        assert!(!is_backend_healthy(address, u32::MAX, None));
    }

    #[test]
    fn health_check_rejects_another_server_on_the_configured_port() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let response_thread = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0; 128];
            let _ = stream.read(&mut request);
            let body = b"{\"status\":\"ok\",\"processId\":123,\"databaseName\":\"other\"}";
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                std::str::from_utf8(body).unwrap()
            );
            let _ = stream.write_all(response.as_bytes());
        });
        assert!(!is_backend_healthy(address, 456, None));
        response_thread.join().unwrap();
    }

    #[test]
    fn health_check_accepts_only_the_matching_process_identity() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let process_id = std::process::id();
        let response_thread = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0; 128];
            let _ = stream.read(&mut request);
            let body = format!(
                "{{\"status\":\"ok\",\"processId\":{process_id},\"databaseName\":\"posengine\"}}"
            );
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(response.as_bytes());
        });
        assert!(is_backend_healthy(address, process_id, Some("posengine")));
        response_thread.join().unwrap();
    }

    #[test]
    fn node_runtime_support_matches_prisma_engine_requirements() {
        assert_eq!(parse_node_major_minor("v20.19.3"), Some((20, 19)));
        assert_eq!(parse_node_major_minor("v22.12.0"), Some((22, 12)));
        assert_eq!(parse_node_major_minor("v24.0.0"), Some((24, 0)));
        assert_eq!(parse_node_major_minor("v18.19.1"), Some((18, 19)));
        assert_eq!(parse_node_major_minor("not-node"), None);
    }
}
