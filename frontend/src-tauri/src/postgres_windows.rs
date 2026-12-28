use crate::supervisor::{DesktopDatabaseRuntime, SecretString};
use serde::Deserialize;
use std::collections::HashSet;
use std::ffi::c_void;
use std::fs::OpenOptions;
use std::io::Write;
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::ptr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use windows_sys::Win32::System::Services::{
    CloseServiceHandle, OpenSCManagerW, OpenServiceW, QueryServiceStatusEx, SC_MANAGER_CONNECT,
    SC_STATUS_PROCESS_INFO, SERVICE_QUERY_STATUS, SERVICE_STATUS_PROCESS,
};
use zeroize::{Zeroize, Zeroizing};

const SERVICE_NAME: &str = "PosEnginePostgres";
const SERVICE_ACCOUNT: &str = "NT AUTHORITY\\NetworkService";
const DATABASE_NAME: &str = "posengine";
const MIGRATION_ROLE: &str = "posengine_migrator";
const RUNTIME_ROLE: &str = "posengine_runtime";
const ENTROPY: &[u8] = b"PosEngine/Desktop/Postgres/v1";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InstallationManifest {
    format_version: u8,
    postgres_version: String,
    service_name: String,
    service_account: String,
    service_start_mode: String,
    data_directory: PathBuf,
    database_name: String,
    port: u16,
    cluster_identifier: String,
    migration_role: String,
    runtime_role: String,
    installer_user_sid: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProtectedSecrets {
    migration_password: String,
    runtime_password: String,
}

enum MigrationCheckOutcome {
    UpToDate,
    NeedsInitialMigrate,
    NeedsBackupAndMigrate(usize),
}

pub(crate) fn start_and_migrate(
    resource_directory: &Path,
    node_executable: &Path,
    backend_directory: &Path,
    app_local_data_directory: &Path,
) -> Result<DesktopDatabaseRuntime, String> {
    let total_timer = Instant::now();
    let program_data = std::env::var_os("ProgramData")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\ProgramData"));
    let root = program_data.join(r"PosEngine\postgres");
    let manifest_path = root.join("installation.json");
    let secrets_path = root.join("secrets.dpapi");
    let manifest_bytes = std::fs::read(&manifest_path).map_err(|_| {
        "PosEngine PostgreSQL is not provisioned. Repair or reinstall using the elevated installer."
            .to_string()
    })?;
    let manifest: InstallationManifest = serde_json::from_slice(&manifest_bytes).map_err(|_| {
        "PosEngine PostgreSQL installation metadata is invalid; no data was changed.".to_string()
    })?;
    validate_manifest(&manifest, &root)?;

    let pg_directory = root.join(r"runtime\pgsql");
    let pg_bin = pg_directory.join("bin");
    let parallel_timer = Instant::now();
    let (
        version_res,
        control_res,
        service_res,
        node_res,
        jwt_res,
        pg_ready_res,
    ) = std::thread::scope(|scope| {
        let h_version = scope.spawn(|| validate_cluster_version(&manifest, &pg_bin));
        let h_control = scope.spawn(|| validate_cluster_control(&manifest, &pg_bin));
        let h_service = scope.spawn(|| validate_service(&manifest, &pg_bin));
        let h_node = scope.spawn(|| crate::supervisor::validate_node_runtime(node_executable));
        let h_jwt = scope.spawn(|| crate::runtime_secrets::load_or_create(app_local_data_directory));
        let h_ready = scope.spawn(|| -> Result<(ProtectedSecrets, Zeroizing<String>, MigrationCheckOutcome, u128), String> {
            let already_running = ensure_service_running()?;
            wait_for_postgres(&pg_bin, manifest.port, already_running)?;
            let encrypted_secrets = std::fs::read(&secrets_path).map_err(|_| {
                "Protected PostgreSQL credentials are missing; the database was left untouched."
                    .to_string()
            })?;
            let mut plaintext = Zeroizing::new(dpapi_unprotect(&encrypted_secrets)?);
            let mut secrets: ProtectedSecrets = serde_json::from_slice(&plaintext)
                .map_err(|_| "Protected PostgreSQL credentials could not be decoded.".to_string())?;
            plaintext.zeroize();
            if !is_hex_secret(&secrets.migration_password)
                || !is_hex_secret(&secrets.runtime_password)
            {
                secrets.migration_password.zeroize();
                secrets.runtime_password.zeroize();
                return Err("Protected PostgreSQL credentials have an invalid format.".into());
            }
            let mut migration_url = Zeroizing::new(format!(
                "postgresql://{MIGRATION_ROLE}:{}@127.0.0.1:{}/{DATABASE_NAME}?sslmode=disable",
                secrets.migration_password, manifest.port
            ));
            let check_timer = Instant::now();
            let outcome = match check_pending_migrations(
                &pg_bin,
                manifest.port,
                &secrets.migration_password,
                backend_directory,
                app_local_data_directory,
                &migration_url,
            ) {
                Ok(outcome) => outcome,
                Err(error) => {
                    secrets.migration_password.zeroize();
                    secrets.runtime_password.zeroize();
                    migration_url.zeroize();
                    return Err(error);
                }
            };
            let check_ms = check_timer.elapsed().as_millis();
            Ok((secrets, migration_url, outcome, check_ms))
        });

        let v = h_version
            .join()
            .unwrap_or_else(|_| Err("Cluster version check thread panicked.".to_string()));
        let c = h_control
            .join()
            .unwrap_or_else(|_| Err("Cluster identity check thread panicked.".to_string()));
        let s = h_service
            .join()
            .unwrap_or_else(|_| Err("Service validation thread panicked.".to_string()));
        let n = h_node
            .join()
            .unwrap_or_else(|_| Err("Node runtime check thread panicked.".to_string()));
        let j = h_jwt
            .join()
            .unwrap_or_else(|_| Err("Runtime secrets thread panicked.".to_string()));
        let r = h_ready
            .join()
            .unwrap_or_else(|_| Err("PostgreSQL readiness check thread panicked.".to_string()));
        (v, c, s, n, j, r)
    });
    let parallel_ms = parallel_timer.elapsed().as_millis();

    let mut pg_ready_res = pg_ready_res;
    if let Err(error) = version_res.and(control_res).and(service_res).and(node_res) {
        if let Ok((ref mut secrets, ref mut migration_url, _, _)) = pg_ready_res {
            secrets.migration_password.zeroize();
            secrets.runtime_password.zeroize();
            migration_url.zeroize();
        }
        return Err(error);
    }
    let jwt_secret = match jwt_res {
        Ok(jwt) => jwt,
        Err(error) => {
            if let Ok((ref mut secrets, ref mut migration_url, _, _)) = pg_ready_res {
                secrets.migration_password.zeroize();
                secrets.runtime_password.zeroize();
                migration_url.zeroize();
            }
            return Err(error);
        }
    };
    let (mut secrets, mut migration_url, migration_outcome, check_ms) = pg_ready_res?;

    let migration_timer = Instant::now();
    let needs_migrations = match migration_outcome {
        MigrationCheckOutcome::UpToDate => false,
        MigrationCheckOutcome::NeedsInitialMigrate => {
            if let Err(error) = run_migrations(
                resource_directory,
                node_executable,
                backend_directory,
                app_local_data_directory,
                &migration_url,
            ) {
                secrets.migration_password.zeroize();
                secrets.runtime_password.zeroize();
                migration_url.zeroize();
                return Err(error);
            }
            true
        }
        MigrationCheckOutcome::NeedsBackupAndMigrate(pending_count) => {
            if let Err(error) = create_pre_migration_backup(
                &pg_bin,
                manifest.port,
                &secrets.migration_password,
                app_local_data_directory,
                &migration_url,
                pending_count,
            )
            .and_then(|()| {
                run_migrations(
                    resource_directory,
                    node_executable,
                    backend_directory,
                    app_local_data_directory,
                    &migration_url,
                )
            }) {
                secrets.migration_password.zeroize();
                secrets.runtime_password.zeroize();
                migration_url.zeroize();
                return Err(error);
            }
            true
        }
    };
    let migration_ms = check_ms + migration_timer.elapsed().as_millis();
    migration_url.zeroize();

    let runtime_url = SecretString::new(format!(
        "postgresql://{RUNTIME_ROLE}:{}@127.0.0.1:{}/{DATABASE_NAME}?sslmode=disable",
        secrets.runtime_password, manifest.port
    ));
    secrets.migration_password.zeroize();
    secrets.runtime_password.zeroize();

    log::info!(
        "PostgreSQL startup checks completed (parallel_checks={parallel_ms}ms, migration_check={migration_ms}ms, needs_migrations={needs_migrations}, total={}ms).",
        total_timer.elapsed().as_millis()
    );

    Ok(DesktopDatabaseRuntime {
        runtime_url,
        jwt_secret,
        port: manifest.port,
        parallel_ms,
        migration_ms,
        needs_migrations,
    })
}

fn validate_manifest(manifest: &InstallationManifest, root: &Path) -> Result<(), String> {
    let expected_data_directory = root.join("data");
    if manifest.format_version != 1
        || manifest.postgres_version != "18.6"
        || manifest.service_name != SERVICE_NAME
        || manifest.service_account != SERVICE_ACCOUNT
        || manifest.service_start_mode != "Auto"
        || manifest.database_name != DATABASE_NAME
        || manifest.migration_role != MIGRATION_ROLE
        || manifest.runtime_role != RUNTIME_ROLE
        || manifest.port < 1024
        || !manifest
            .cluster_identifier
            .bytes()
            .all(|byte| byte.is_ascii_digit())
        || !same_path(&manifest.data_directory, &expected_data_directory)
        || manifest.installer_user_sid.is_empty()
    {
        return Err("PosEngine PostgreSQL metadata does not match this installation; the data was left untouched.".into());
    }
    Ok(())
}

fn same_path(left: &Path, right: &Path) -> bool {
    left.to_string_lossy()
        .eq_ignore_ascii_case(&right.to_string_lossy())
}

fn validate_cluster_version(manifest: &InstallationManifest, pg_bin: &Path) -> Result<(), String> {
    let version_file = std::fs::read_to_string(manifest.data_directory.join("PG_VERSION"))
        .map_err(|_| "PosEngine PostgreSQL data directory is missing its version marker; data was left untouched.".to_string())?;
    if version_file.trim() != "18" {
        return Err("PosEngine PostgreSQL data directory has an unexpected version; data was left untouched.".into());
    }
    let postgres = pg_bin.join("postgres.exe");
    let version = run_output_args(&postgres, &["--version"])?;
    if !String::from_utf8_lossy(&version.stdout).contains("PostgreSQL) 18.6") {
        return Err("Installed PostgreSQL executables do not match version 18.6.".into());
    }
    Ok(())
}

fn validate_cluster_control(manifest: &InstallationManifest, pg_bin: &Path) -> Result<(), String> {
    let mut control_command = Command::new(pg_bin.join("pg_controldata.exe"));
    control_command
        .args(["-D", manifest.data_directory.to_string_lossy().as_ref()])
        .env("LANG", "en")
        .env("LC_MESSAGES", "C")
        .env_remove("LANGUAGE")
        .env_remove("LC_ALL")
        .env_remove("LC_COLLATE")
        .env_remove("LC_CTYPE")
        .env_remove("LC_MONETARY")
        .env_remove("LC_NUMERIC")
        .env_remove("LC_TIME");
    let control = run_output(&mut control_command)?;
    let identifier = parse_cluster_identifier(&String::from_utf8_lossy(&control.stdout))?;
    if identifier != manifest.cluster_identifier {
        return Err("PostgreSQL cluster identity does not match the installation record; data was left untouched.".into());
    }
    Ok(())
}

fn validate_service(manifest: &InstallationManifest, pg_bin: &Path) -> Result<(), String> {
    let service = run_output(Command::new("sc.exe").args(["qc", SERVICE_NAME]))?;
    let service = String::from_utf8_lossy(&service.stdout).to_lowercase();
    let ctl = pg_bin.join("pg_ctl.exe").to_string_lossy().to_lowercase();
    let data = manifest.data_directory.to_string_lossy().to_lowercase();
    if !service.contains(&ctl)
        || !service.contains(&data)
        || !service.contains("networkservice")
        || !service.contains("auto_start")
    {
        return Err("Windows PostgreSQL service configuration does not match the private PosEngine installation record.".into());
    }
    Ok(())
}

fn ensure_service_running() -> Result<bool, String> {
    let status = query_service_status()?;
    if status == windows_sys::Win32::System::Services::SERVICE_RUNNING {
        return Ok(true);
    }
    let start = run_output(Command::new("sc.exe").args(["start", SERVICE_NAME]));
    if let Err(error) = start {
        if query_service_status().ok()
            != Some(windows_sys::Win32::System::Services::SERVICE_RUNNING)
        {
            return Err(format!(
                "The PosEngine PostgreSQL service could not be started ({error}). Ask an administrator to check the service permissions."
            ));
        }
    }
    let deadline = std::time::Instant::now() + Duration::from_secs(90);
    while Instant::now() < deadline {
        if query_service_status().ok()
            == Some(windows_sys::Win32::System::Services::SERVICE_RUNNING)
        {
            return Ok(false);
        }
        thread::sleep(Duration::from_millis(500));
    }
    Err("The PosEngine PostgreSQL service did not reach the running state.".into())
}

fn query_service_status() -> Result<u32, String> {
    let service_name: Vec<u16> = SERVICE_NAME.encode_utf16().chain(Some(0)).collect();
    let manager = unsafe { OpenSCManagerW(ptr::null(), ptr::null(), SC_MANAGER_CONNECT) };
    if manager.is_null() {
        return Err("Windows service control manager could not be opened.".into());
    }
    let service = unsafe { OpenServiceW(manager, service_name.as_ptr(), SERVICE_QUERY_STATUS) };
    if service.is_null() {
        unsafe { CloseServiceHandle(manager) };
        return Err("The PosEngine PostgreSQL service could not be queried.".into());
    }

    let mut status = SERVICE_STATUS_PROCESS::default();
    let mut bytes_needed = 0u32;
    let result = unsafe {
        QueryServiceStatusEx(
            service,
            SC_STATUS_PROCESS_INFO,
            (&mut status as *mut SERVICE_STATUS_PROCESS).cast::<u8>(),
            std::mem::size_of::<SERVICE_STATUS_PROCESS>() as u32,
            &mut bytes_needed,
        )
    };
    unsafe {
        CloseServiceHandle(service);
        CloseServiceHandle(manager);
    }
    if result == 0 {
        return Err("Windows could not read the PosEngine PostgreSQL service state.".into());
    }
    Ok(status.dwCurrentState)
}

fn wait_for_postgres(
    pg_bin: &Path,
    port: u16,
    service_was_already_running: bool,
) -> Result<(), String> {
    if service_was_already_running {
        let addr = SocketAddr::from(([127, 0, 0, 1], port));
        if TcpStream::connect_timeout(&addr, Duration::from_millis(500)).is_ok() {
            return Ok(());
        }
    }
    let deadline = Instant::now() + Duration::from_secs(90);
    while Instant::now() < deadline {
        if run_output_args(
            &pg_bin.join("pg_isready.exe"),
            &[
                "-q",
                "-h",
                "127.0.0.1",
                "-p",
                &port.to_string(),
                "-d",
                DATABASE_NAME,
            ],
        )
        .is_ok()
        {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(300));
    }
    Err("PostgreSQL did not accept loopback connections on its persisted port.".into())
}

fn parse_cluster_identifier(output: &str) -> Result<String, String> {
    let mut identifier = None;
    for line in output.lines() {
        if let Some(value) = line.strip_prefix("Database system identifier:") {
            let value = value.trim();
            let numeric = value.parse::<u64>().ok().filter(|value| *value > 0);
            if numeric.is_none() || !value.bytes().all(|byte| byte.is_ascii_digit()) {
                return Err("PostgreSQL returned an invalid system identifier.".into());
            }
            if identifier.replace(value.to_string()).is_some() {
                return Err("PostgreSQL returned multiple system identifiers.".into());
            }
        }
    }
    identifier.ok_or_else(|| {
        "PostgreSQL system identifier could not be read in the required English format.".into()
    })
}

static NEXT_PGPASS_ID: AtomicU64 = AtomicU64::new(0);

struct TempPgPassFile {
    path: PathBuf,
    written_len: usize,
}

impl TempPgPassFile {
    fn create(
        pgpass_dir: &Path,
        host: &str,
        port: u16,
        database: &str,
        username: &str,
        password: &str,
    ) -> Result<Self, String> {
        std::fs::create_dir_all(pgpass_dir)
            .map_err(|_| "Cannot create the private PostgreSQL password directory.".to_string())?;
        crate::supervisor::secure_directory(pgpass_dir)?;

        let line = format_pgpass_line(host, port, database, username, password)?;
        let file_name = format!(
            "posengine-{}-{}.pgpass.tmp",
            std::process::id(),
            NEXT_PGPASS_ID.fetch_add(1, Ordering::Relaxed)
        );
        let path = pgpass_dir.join(file_name);

        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options
            .open(&path)
            .map_err(|_| "Cannot create the private PostgreSQL password file.".to_string())?;
        let guard = Self {
            path,
            written_len: line.len(),
        };
        file.write_all(line.as_bytes())
            .and_then(|_| file.sync_all())
            .map_err(|_| "Cannot write the private PostgreSQL password file.".to_string())?;
        drop(file);

        crate::supervisor::secure_directory(pgpass_dir)?;
        Ok(guard)
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempPgPassFile {
    fn drop(&mut self) {
        let zero_len = self.written_len.clamp(64, 4096);
        if let Ok(mut file) = OpenOptions::new().write(true).open(&self.path) {
            let zeros = vec![0_u8; zero_len];
            let _ = file.write_all(&zeros);
            let _ = file.sync_all();
        }
        let _ = std::fs::remove_file(&self.path);
    }
}

struct TempFileCleanup {
    path: PathBuf,
    armed: bool,
}

impl TempFileCleanup {
    fn new(path: PathBuf) -> Self {
        Self { path, armed: true }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for TempFileCleanup {
    fn drop(&mut self) {
        if self.armed {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

fn check_pending_migrations(
    pg_bin: &Path,
    port: u16,
    migration_password: &str,
    backend_directory: &Path,
    app_local_data_directory: &Path,
    database_url: &str,
) -> Result<MigrationCheckOutcome, String> {
    let local_migrations = enumerate_local_migrations(backend_directory)?;
    if local_migrations.is_empty() {
        return Ok(MigrationCheckOutcome::UpToDate);
    }

    let psql = pg_bin.join("psql.exe");
    if !psql.is_file() {
        return Err(
            "PostgreSQL client (psql.exe) is missing; pre-migration verification aborted."
                .to_string(),
        );
    }

    let pgpass_dir = app_local_data_directory.join("pgpass");
    let pgpass = TempPgPassFile::create(
        &pgpass_dir,
        "127.0.0.1",
        port,
        DATABASE_NAME,
        MIGRATION_ROLE,
        migration_password,
    )?;

    let port_str = port.to_string();
    let applied_output = match run_psql_query(
        &psql,
        pg_bin,
        pgpass.path(),
        &port_str,
        "SELECT migration_name FROM public.\"_prisma_migrations\" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL",
        database_url,
    ) {
        Ok(output) => output,
        Err(original_err) => {
            let regclass_output = run_psql_query(
                &psql,
                pg_bin,
                pgpass.path(),
                &port_str,
                "SELECT COALESCE(to_regclass('public.\"_prisma_migrations\"')::text, '')",
                database_url,
            )?;
            if regclass_output.trim().is_empty() {
                return Ok(MigrationCheckOutcome::NeedsInitialMigrate);
            }
            return Err(original_err);
        }
    };
    let finished_migrations = parse_psql_migration_names(&applied_output);
    let pending = compute_pending_migrations(&local_migrations, &finished_migrations);
    if pending.is_empty() {
        return Ok(MigrationCheckOutcome::UpToDate);
    }
    Ok(MigrationCheckOutcome::NeedsBackupAndMigrate(pending.len()))
}

fn create_pre_migration_backup(
    pg_bin: &Path,
    port: u16,
    migration_password: &str,
    app_local_data_directory: &Path,
    database_url: &str,
    pending_count: usize,
) -> Result<(), String> {
    let pg_dump = pg_bin.join("pg_dump.exe");
    let pg_restore = pg_bin.join("pg_restore.exe");
    if !pg_dump.is_file() || !pg_restore.is_file() {
        return Err(
            "PostgreSQL backup tools (pg_dump.exe / pg_restore.exe) are missing; database migration was aborted before making any changes."
                .to_string(),
        );
    }

    let pgpass_dir = app_local_data_directory.join("pgpass");
    let pgpass = TempPgPassFile::create(
        &pgpass_dir,
        "127.0.0.1",
        port,
        DATABASE_NAME,
        MIGRATION_ROLE,
        migration_password,
    )?;
    let port_str = port.to_string();

    let backup_dir = app_local_data_directory.join("backups").join("pre-migration");
    std::fs::create_dir_all(&backup_dir).map_err(|_| {
        "Cannot create the private pre-migration backup directory; database migration was aborted."
            .to_string()
    })?;
    crate::supervisor::secure_directory(&backup_dir)?;

    let unix_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let (tmp_path, final_path) = resolve_unique_backup_paths(&backup_dir, unix_secs);
    let mut tmp_cleanup = TempFileCleanup::new(tmp_path.clone());

    let mut dump_cmd = configure_pg_client_command(&pg_dump, pg_bin, Some(pgpass.path()));
    dump_cmd.args([
        std::ffi::OsStr::new("-w"),
        std::ffi::OsStr::new("--format=custom"),
        std::ffi::OsStr::new("--file"),
        tmp_path.as_os_str(),
        std::ffi::OsStr::new("--host"),
        std::ffi::OsStr::new("127.0.0.1"),
        std::ffi::OsStr::new("--port"),
        std::ffi::OsStr::new(&port_str),
        std::ffi::OsStr::new("--username"),
        std::ffi::OsStr::new(MIGRATION_ROLE),
        std::ffi::OsStr::new("--dbname"),
        std::ffi::OsStr::new(DATABASE_NAME),
    ]);
    let dump_output = dump_cmd.output().map_err(|_| {
        "Could not start pg_dump.exe for the pre-migration backup; database migration was aborted."
            .to_string()
    })?;
    if !dump_output.status.success() {
        let exit_code = dump_output.status.code().unwrap_or(-1);
        let stdout = String::from_utf8_lossy(&dump_output.stdout);
        let stderr = String::from_utf8_lossy(&dump_output.stderr);
        let diagnostic = format!(
            "Pre-migration pg_dump failed (exit code {exit_code}).\r\nTool={}\r\nTarget={}\r\n\r\nSTDERR:\r\n{stderr}\r\nSTDOUT:\r\n{stdout}\r\n",
            pg_dump.display(),
            tmp_path.display()
        );
        let log_message = record_failure_diagnostic(&diagnostic, database_url);
        return Err(format!(
            "Pre-migration database backup failed with exit code {exit_code}; database migration was aborted without modifying the database.{log_message}"
        ));
    }

    validate_backup_archive(
        &pg_restore,
        pg_bin,
        &tmp_path,
        database_url,
        diagnostic_log_path().as_deref(),
    )?;

    std::fs::rename(&tmp_path, &final_path).map_err(|_| {
        "Failed to finalize the pre-migration database backup; database migration was aborted."
            .to_string()
    })?;
    tmp_cleanup.disarm();
    crate::supervisor::secure_directory(&backup_dir)?;

    log::info!(
        "Created pre-migration database backup at {} ({} pending migration(s)).",
        final_path.display(),
        pending_count
    );
    Ok(())
}

fn validate_backup_archive(
    pg_restore: &Path,
    pg_bin: &Path,
    dump_path: &Path,
    database_url: &str,
    diagnostic_log: Option<&Path>,
) -> Result<(), String> {
    let metadata = std::fs::metadata(dump_path).map_err(|_| {
        "Pre-migration backup file could not be inspected; database migration was aborted."
            .to_string()
    })?;
    if !metadata.is_file() || metadata.len() == 0 {
        let diagnostic = format!(
            "Pre-migration backup validation failed: dump file {} is missing or empty ({} bytes).\r\n",
            dump_path.display(),
            metadata.len()
        );
        let log_message = record_failure_diagnostic_to(diagnostic_log, &diagnostic, database_url);
        return Err(format!(
            "Pre-migration database backup produced an empty archive; database migration was aborted.{log_message}"
        ));
    }

    let mut restore_cmd = configure_pg_client_command(pg_restore, pg_bin, None);
    restore_cmd.args([std::ffi::OsStr::new("--list"), dump_path.as_os_str()]);
    let output = restore_cmd.output().map_err(|_| {
        "Could not start pg_restore.exe to verify the pre-migration backup; database migration was aborted."
            .to_string()
    })?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    if !output.status.success() || stdout.trim().is_empty() {
        let exit_code = output.status.code().unwrap_or(-1);
        let stderr = String::from_utf8_lossy(&output.stderr);
        let diagnostic = format!(
            "Pre-migration pg_restore --list verification failed (exit code {exit_code}).\r\nTool={}\r\nArchive={}\r\n\r\nSTDERR:\r\n{stderr}\r\nSTDOUT:\r\n{stdout}\r\n",
            pg_restore.display(),
            dump_path.display()
        );
        let log_message = record_failure_diagnostic_to(diagnostic_log, &diagnostic, database_url);
        return Err(format!(
            "Pre-migration database backup failed integrity verification (exit code {exit_code}); database migration was aborted.{log_message}"
        ));
    }
    Ok(())
}

fn run_psql_query(
    psql: &Path,
    pg_bin: &Path,
    pgpass_path: &Path,
    port_str: &str,
    sql: &str,
    database_url: &str,
) -> Result<String, String> {
    let mut command = configure_pg_client_command(psql, pg_bin, Some(pgpass_path));
    command.args([
        "-X",
        "-w",
        "-A",
        "-t",
        "-v",
        "ON_ERROR_STOP=1",
        "-h",
        "127.0.0.1",
        "-p",
        port_str,
        "-U",
        MIGRATION_ROLE,
        "-d",
        DATABASE_NAME,
        "-c",
        sql,
    ]);
    let output = command.output().map_err(|_| {
        "Could not start psql.exe to inspect applied Prisma migrations; database migration was aborted."
            .to_string()
    })?;
    if !output.status.success() {
        let exit_code = output.status.code().unwrap_or(-1);
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        let diagnostic = format!(
            "Pre-migration psql.exe check failed (exit code {exit_code}).\r\nTool={}\r\nPGPass={}\r\n\r\nSTDERR:\r\n{stderr}\r\nSTDOUT:\r\n{stdout}\r\n",
            psql.display(),
            pgpass_path.display()
        );
        let log_message = record_failure_diagnostic(&diagnostic, database_url);
        return Err(format!(
            "Could not inspect PostgreSQL migration state before updating (exit code {exit_code}); database migration was aborted.{log_message}"
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn configure_pg_client_command(
    program: &Path,
    pg_bin: &Path,
    pgpass_file: Option<&Path>,
) -> Command {
    let mut command = Command::new(program);
    command
        .env_clear()
        .env("LANG", "en")
        .env("LC_MESSAGES", "C")
        .env("PATH", pg_bin)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    if let Some(pgpass) = pgpass_file {
        command.env("PGPASSFILE", pgpass);
    }
    for key in ["SystemRoot", "TEMP", "TMP"] {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    configure_no_console(&mut command);
    command
}

fn enumerate_local_migrations(backend_directory: &Path) -> Result<Vec<String>, String> {
    let migrations_dir = backend_directory.join("prisma").join("migrations");
    if !migrations_dir.is_dir() {
        return Err(
            "Packaged Prisma migrations directory is missing; database startup was aborted."
                .to_string(),
        );
    }
    let entries = std::fs::read_dir(&migrations_dir).map_err(|_| {
        "Cannot read packaged Prisma migrations directory; database startup was aborted.".to_string()
    })?;
    let mut migrations = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|_| {
            "Cannot inspect packaged Prisma migration entry; database startup was aborted."
                .to_string()
        })?;
        let file_type = entry.file_type().map_err(|_| {
            "Cannot determine packaged Prisma migration entry type; database startup was aborted."
                .to_string()
        })?;
        if file_type.is_symlink() {
            return Err(
                "Packaged Prisma migrations directory contains an unexpected symbolic link; database startup was aborted."
                    .to_string(),
            );
        }
        if !file_type.is_dir() {
            continue;
        }
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else {
            return Err(
                "Packaged Prisma migrations directory contains a non-UTF-8 folder name; database startup was aborted."
                    .to_string(),
            );
        };
        if name.starts_with('.') {
            continue;
        }
        if entry.path().join("migration.sql").is_file() {
            migrations.push(name.to_string());
        }
    }
    migrations.sort();
    Ok(migrations)
}

fn parse_psql_migration_names(stdout: &str) -> HashSet<String> {
    stdout
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(ToString::to_string)
        .collect()
}

fn compute_pending_migrations(
    local_migrations: &[String],
    finished_migrations: &HashSet<String>,
) -> Vec<String> {
    local_migrations
        .iter()
        .filter(|name| !finished_migrations.contains(*name))
        .cloned()
        .collect()
}

fn escape_pgpass_field(value: &str) -> Result<String, String> {
    if value.chars().any(|ch| ch.is_control()) {
        return Err("PostgreSQL connection field contains unsupported control characters.".into());
    }
    let mut escaped = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '\\' => escaped.push_str(r"\\"),
            ':' => escaped.push_str(r"\:"),
            _ => escaped.push(ch),
        }
    }
    Ok(escaped)
}

fn format_pgpass_line(
    host: &str,
    port: u16,
    database: &str,
    username: &str,
    password: &str,
) -> Result<Zeroizing<String>, String> {
    let host = escape_pgpass_field(host)?;
    let port_str = port.to_string();
    let database = escape_pgpass_field(database)?;
    let username = escape_pgpass_field(username)?;
    let password = escape_pgpass_field(password)?;
    Ok(Zeroizing::new(format!(
        "{host}:{port_str}:{database}:{username}:{password}\n"
    )))
}

fn format_utc_backup_timestamp(unix_secs: u64) -> String {
    let days = (unix_secs / 86_400) as i64;
    let secs_of_day = unix_secs % 86_400;
    let hour = secs_of_day / 3600;
    let minute = (secs_of_day % 3600) / 60;
    let second = secs_of_day % 60;

    // Howard Hinnant's civil_from_days algorithm (days since 1970-01-01).
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };

    format!("{year:04}{m:02}{d:02}-{hour:02}{minute:02}{second:02}Z")
}

fn format_pre_migration_backup_filename(unix_secs: u64, disambiguator: Option<u32>) -> String {
    let ts = format_utc_backup_timestamp(unix_secs);
    match disambiguator {
        None => format!("PosEngine_PreMigration_{ts}.dump"),
        Some(n) => format!("PosEngine_PreMigration_{ts}-{n}.dump"),
    }
}

fn resolve_unique_backup_paths(backup_dir: &Path, unix_secs: u64) -> (PathBuf, PathBuf) {
    let mut disambiguator = None;
    loop {
        let final_filename = format_pre_migration_backup_filename(unix_secs, disambiguator);
        let final_path = backup_dir.join(&final_filename);
        if !final_path.exists() {
            let tmp_path = backup_dir.join(format!(".{final_filename}.{}.tmp", std::process::id()));
            return (tmp_path, final_path);
        }
        disambiguator = Some(disambiguator.map_or(1, |n| n + 1));
    }
}

fn diagnostic_log_path() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .map(|path| {
            path.join("PosEngine")
                .join("diagnostics")
                .join("migration-failure.log")
        })
}

fn record_failure_diagnostic(diagnostic: &str, database_url: &str) -> String {
    record_failure_diagnostic_to(diagnostic_log_path().as_deref(), diagnostic, database_url)
}

fn record_failure_diagnostic_to(
    log_path: Option<&Path>,
    diagnostic: &str,
    database_url: &str,
) -> String {
    let redacted = redact_migration_diagnostic(diagnostic, database_url);
    let log_result =
        log_path.map(|path| crate::supervisor::append_private_diagnostic(path, &redacted));
    match (log_result, log_path) {
        (Some(Ok(())), Some(path)) => format!(
            " Diagnostic details (credentials redacted) were saved to {}.",
            path.display()
        ),
        (Some(Err(_)), _) => " Diagnostic details could not be saved securely.".to_string(),
        _ => " LOCALAPPDATA is unavailable, so diagnostic details were not saved.".to_string(),
    }
}

fn run_migrations(
    resource_directory: &Path,
    node_executable: &Path,
    backend_directory: &Path,
    app_local_data_directory: &Path,
    database_url: &str,
) -> Result<(), String> {
    let prisma_cli = backend_directory.join(r"node_modules\prisma\build\index.js");
    let prisma_cli_argument = Path::new("node_modules")
        .join("prisma")
        .join("build")
        .join("index.js");
    if !prisma_cli.is_file() || !node_executable.is_file() {
        return Err("The packaged Node.js runtime or Prisma migration CLI is missing.".into());
    }
    let prisma_cache = app_local_data_directory.join("prisma-cache");
    std::fs::create_dir_all(&prisma_cache)
        .map_err(|_| "Cannot create the private Prisma cache directory.".to_string())?;
    crate::supervisor::secure_directory(&prisma_cache)?;
    let mut command = Command::new(node_executable);
    command
        .args([
            prisma_cli_argument.as_os_str(),
            std::ffi::OsStr::new("migrate"),
            std::ffi::OsStr::new("deploy"),
        ])
        .current_dir(backend_directory)
        .env_clear()
        .env("DATABASE_URL", database_url)
        .env("NODE_ENV", "production")
        .env("CACHE_DIR", &prisma_cache)
        .env(
            "PATH",
            format!(
                "{};{}",
                node_executable
                    .parent()
                    .unwrap_or(resource_directory)
                    .display(),
                std::env::var("PATH").unwrap_or_default()
            ),
        )
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    disable_jiti_filesystem_cache(&mut command);
    configure_no_console(&mut command);
    for key in ["SystemRoot", "TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA"] {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    let output = command
        .output()
        .map_err(|_| "Could not start the packaged Prisma migration process.".to_string())?;
    if !output.status.success() {
        let exit_code = output.status.code().unwrap_or(-1);
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        let diagnostic = format!(
            "Prisma migrate deploy failed (exit code {exit_code}).\r\nNode={}\r\nCLI={}\r\nWorkingDirectory={}\r\n\r\nSTDERR:\r\n{stderr}\r\nSTDOUT:\r\n{stdout}\r\n",
            node_executable.display(),
            prisma_cli.display(),
            backend_directory.display()
        );
        let log_message = record_failure_diagnostic(&diagnostic, database_url);
        return Err(format!(
            "Prisma migrate deploy failed with exit code {exit_code}. Migrations may be partially applied.{log_message}"
        ));
    }
    Ok(())
}

fn disable_jiti_filesystem_cache(command: &mut Command) {
    command.env("JITI_FS_CACHE", "false");
}

fn configure_no_console(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = command;
}

fn redact_migration_diagnostic(diagnostic: &str, database_url: &str) -> String {
    let mut redacted = diagnostic.replace(database_url, "<redacted DATABASE_URL>");
    if let Some((_, authority_and_rest)) = database_url.split_once("://")
        && let Some((authority, _)) = authority_and_rest.split_once('/')
        && let Some((credentials, _)) = authority.split_once('@')
        && let Some((_, password)) = credentials.split_once(':')
        && !password.is_empty()
    {
        redacted = redacted.replace(password, "<redacted-password>");
    }
    const MAX_DIAGNOSTIC_BYTES: usize = 8192;
    if redacted.len() > MAX_DIAGNOSTIC_BYTES {
        let mut boundary = MAX_DIAGNOSTIC_BYTES;
        while !redacted.is_char_boundary(boundary) {
            boundary -= 1;
        }
        redacted.truncate(boundary);
        redacted.push_str("\r\n[diagnostic truncated]\r\n");
    }
    redacted
}

fn run_output_args(program: &Path, args: &[&str]) -> Result<Output, String> {
    let mut command = Command::new(program);
    command.args(args);
    run_output(&mut command)
}

fn run_output(command: &mut Command) -> Result<Output, String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let output = command
        .output()
        .map_err(|_| "A required PosEngine PostgreSQL process could not be started.".to_string())?;
    if !output.status.success() {
        return Err(format!(
            "A required PostgreSQL or Windows service command failed with exit code {}.",
            output.status.code().unwrap_or(-1)
        ));
    }
    Ok(output)
}

fn is_hex_secret(value: &str) -> bool {
    value.len() == 96 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

#[repr(C)]
struct DataBlob {
    size: u32,
    data: *mut u8,
}

#[link(name = "crypt32")]
unsafe extern "system" {
    fn CryptUnprotectData(
        input: *const DataBlob,
        description: *mut *mut u16,
        entropy: *const DataBlob,
        reserved: *mut c_void,
        prompt: *mut c_void,
        flags: u32,
        output: *mut DataBlob,
    ) -> i32;
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn LocalFree(memory: *mut c_void) -> *mut c_void;
}

fn dpapi_unprotect(encrypted: &[u8]) -> Result<Vec<u8>, String> {
    if encrypted.is_empty() || encrypted.len() > u32::MAX as usize {
        return Err("The protected PostgreSQL credential file is invalid.".into());
    }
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
        data: std::ptr::null_mut(),
    };
    // SAFETY: input and entropy point to valid buffers for the call; output is writable.
    let success = unsafe {
        CryptUnprotectData(
            &input,
            std::ptr::null_mut(),
            &entropy,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            1,
            &mut output,
        )
    };
    if success == 0 || output.data.is_null() || output.size == 0 {
        return Err("Windows could not decrypt the PostgreSQL credentials for this user.".into());
    }
    // SAFETY: DPAPI allocated `output.data` with `output.size` initialized bytes.
    let plaintext =
        unsafe { std::slice::from_raw_parts(output.data, output.size as usize).to_vec() };
    // SAFETY: this memory is owned by DPAPI and is freed using LocalFree.
    unsafe {
        std::ptr::write_bytes(output.data, 0, output.size as usize);
        LocalFree(output.data.cast::<c_void>());
    }
    Ok(plaintext)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_strict_english_cluster_identifier() {
        assert_eq!(
            parse_cluster_identifier("Database system identifier: 7703339359195246528\r\n")
                .unwrap(),
            "7703339359195246528"
        );
    }

    #[test]
    fn rejects_localized_or_malformed_cluster_identifier() {
        for output in [
            "Identificador de sistema: 7703339359195246528\r\n",
            "Database system identifier: 0\r\n",
            "Database system identifier: 12x\r\n",
            "Database system identifier: 18446744073709551616\r\n",
            "Database system identifier: 12\r\nDatabase system identifier: 12\r\n",
        ] {
            assert!(
                parse_cluster_identifier(output).is_err(),
                "accepted {output:?}"
            );
        }
    }

    #[test]
    fn manifest_schema_matches_the_power_shell_provisioner() {
        let root = Path::new(r"C:\ProgramData\PosEngine\postgres");
        let json = serde_json::json!({
            "formatVersion": 1,
            "product": "PosEngine",
            "postgresVersion": "18.6",
            "serviceName": SERVICE_NAME,
            "serviceAccount": SERVICE_ACCOUNT,
            "serviceStartMode": "Auto",
            "dataDirectory": root.join("data"),
            "databaseName": DATABASE_NAME,
            "port": 53436,
            "clusterIdentifier": "7703339359195246528",
            "migrationRole": MIGRATION_ROLE,
            "runtimeRole": RUNTIME_ROLE,
            "credentialProtection": "DPAPI_CurrentUser",
            "installerUserSid": "S-1-5-21-test"
        });
        let manifest: InstallationManifest = serde_json::from_value(json).unwrap();
        assert!(validate_manifest(&manifest, root).is_ok());
    }

    #[test]
    fn migration_failure_diagnostics_redact_connection_credentials_and_limit_size() {
        let url = "postgresql://posengine_migrator:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa@127.0.0.1:53436/posengine?sslmode=disable";
        let output = format!("failed to connect to {url}; password={}", "a".repeat(96));
        let redacted = redact_migration_diagnostic(&output, url);
        assert!(!redacted.contains(url));
        assert!(!redacted.contains(&"a".repeat(96)));
        assert!(redacted.contains("<redacted DATABASE_URL>"));

        let oversized = redact_migration_diagnostic(&"x".repeat(9000), url);
        assert!(oversized.len() <= 8192 + "\r\n[diagnostic truncated]\r\n".len());
        assert!(oversized.ends_with("[diagnostic truncated]\r\n"));
    }

    #[test]
    fn prisma_migration_disables_jiti_filesystem_cache_for_child_process() {
        let mut command = Command::new("node");
        disable_jiti_filesystem_cache(&mut command);
        let jiti_setting = command
            .get_envs()
            .find(|(key, _)| *key == "JITI_FS_CACHE")
            .and_then(|(_, value)| value)
            .and_then(|value| value.to_str());

        assert_eq!(jiti_setting, Some("false"));
    }

    #[cfg(windows)]
    #[test]
    fn prisma_migration_child_does_not_open_a_console_window() {
        const CHILD_PROBE: &str = "POSENGINE_TEST_NO_CONSOLE_PROBE";
        if std::env::var_os(CHILD_PROBE).is_some() {
            #[link(name = "kernel32")]
            unsafe extern "system" {
                fn GetConsoleWindow() -> *mut std::ffi::c_void;
            }
            assert!(unsafe { GetConsoleWindow() }.is_null());
            return;
        }

        let executable = std::env::current_exe().expect("test executable path");
        let mut command = Command::new(executable);
        command
            .args([
                "--exact",
                "postgres_windows::tests::prisma_migration_child_does_not_open_a_console_window",
            ])
            .env(CHILD_PROBE, "1")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        configure_no_console(&mut command);
        let status = command.status().expect("start console-free test child");
        assert!(status.success(), "child did not remain console-free");
    }

    static PG_TEST_DIR_ID: AtomicU64 = AtomicU64::new(0);

    fn isolated_pg_test_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "posengine-pg-backup-test-{}-{}",
            std::process::id(),
            PG_TEST_DIR_ID.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn enumerates_sorted_migration_dirs_and_ignores_lockfile_and_non_dirs() {
        let root = isolated_pg_test_dir();
        let migrations = root.join("prisma").join("migrations");
        std::fs::create_dir_all(migrations.join("20260416150823")).unwrap();
        std::fs::write(
            migrations.join("20260416150823").join("migration.sql"),
            "-- sql",
        )
        .unwrap();
        std::fs::create_dir_all(migrations.join("20260416145616_init")).unwrap();
        std::fs::write(
            migrations.join("20260416145616_init").join("migration.sql"),
            "-- init",
        )
        .unwrap();
        std::fs::create_dir_all(migrations.join(".hidden")).unwrap();
        std::fs::write(migrations.join(".hidden").join("migration.sql"), "-- hidden").unwrap();
        std::fs::create_dir_all(migrations.join("empty_dir")).unwrap();
        std::fs::write(migrations.join("migration_lock.toml"), "provider = \"postgresql\"").unwrap();
        std::fs::write(migrations.join("README.txt"), "readme").unwrap();

        let result = enumerate_local_migrations(&root).unwrap();
        assert_eq!(
            result,
            vec![
                "20260416145616_init".to_string(),
                "20260416150823".to_string()
            ]
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn fails_closed_when_migrations_directory_is_missing() {
        let root = isolated_pg_test_dir();
        let err = enumerate_local_migrations(&root).unwrap_err();
        assert!(err.contains("migrations directory is missing"));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn parses_psql_tuples_only_output_across_crlf_and_lf() {
        assert!(parse_psql_migration_names("").is_empty());
        assert!(parse_psql_migration_names("   \r\n\n  \t ").is_empty());
        let parsed = parse_psql_migration_names(
            " 20260416145616_init \r\n20260416150823\n\r\n20260501000000_next  \n",
        );
        assert_eq!(parsed.len(), 3);
        assert!(parsed.contains("20260416145616_init"));
        assert!(parsed.contains("20260416150823"));
        assert!(parsed.contains("20260501000000_next"));
    }

    #[test]
    fn computes_pending_migrations_preserving_order() {
        let local = vec![
            "20260416145616_init".to_string(),
            "20260416150823".to_string(),
            "20260601000000_add_feature".to_string(),
        ];

        let all_finished: HashSet<String> = local.iter().cloned().collect();
        assert!(compute_pending_migrations(&local, &all_finished).is_empty());

        let partial_finished: HashSet<String> = ["20260416145616_init", "20250101000000_legacy"]
            .into_iter()
            .map(ToString::to_string)
            .collect();
        assert_eq!(
            compute_pending_migrations(&local, &partial_finished),
            vec![
                "20260416150823".to_string(),
                "20260601000000_add_feature".to_string()
            ]
        );

        let none_finished = HashSet::new();
        assert_eq!(compute_pending_migrations(&local, &none_finished), local);
    }

    #[test]
    fn escapes_colons_and_backslashes_in_pgpass_fields() {
        assert_eq!(escape_pgpass_field("plain").unwrap(), "plain");
        assert_eq!(escape_pgpass_field(r"a\b:c").unwrap(), r"a\\b\:c");
        let hex_secret = "a".repeat(96);
        assert_eq!(escape_pgpass_field(&hex_secret).unwrap(), hex_secret);

        let line = format_pgpass_line("127.0.0.1", 53436, "posengine", "posengine_migrator", r"p:w\d")
            .unwrap();
        assert_eq!(
            line.as_str(),
            "127.0.0.1:53436:posengine:posengine_migrator:p\\:w\\\\d\n"
        );
    }

    #[test]
    fn rejects_control_characters_in_pgpass_fields() {
        for bad in ["abc\ndef", "abc\rdef", "abc\0def"] {
            assert!(escape_pgpass_field(bad).is_err());
            assert!(
                format_pgpass_line("127.0.0.1", 53436, "posengine", "posengine_migrator", bad)
                    .is_err()
            );
        }
    }

    #[test]
    fn temp_pgpass_file_secures_writes_and_deletes_on_drop() {
        let root = isolated_pg_test_dir();
        let pgpass_dir = root.join("pgpass");
        let secret = "b".repeat(96);
        let pgpass_path = {
            let guard = TempPgPassFile::create(
                &pgpass_dir,
                "127.0.0.1",
                53436,
                DATABASE_NAME,
                MIGRATION_ROLE,
                &secret,
            )
            .unwrap();
            let path = guard.path().to_path_buf();
            assert!(path.is_file());
            let content = std::fs::read_to_string(&path).unwrap();
            assert_eq!(
                content,
                format!("127.0.0.1:53436:{DATABASE_NAME}:{MIGRATION_ROLE}:{secret}\n")
            );
            path
        };
        assert!(
            !pgpass_path.exists(),
            "TempPgPassFile must delete file on Drop"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn formats_windows_safe_utc_backup_filenames() {
        assert_eq!(format_utc_backup_timestamp(0), "19700101-000000Z");
        // 2024-02-29T23:59:59Z (leap day)
        assert_eq!(
            format_utc_backup_timestamp(1_709_251_199),
            "20240229-235959Z"
        );
        // 2026-12-02T08:05:00Z
        assert_eq!(
            format_utc_backup_timestamp(1_796_198_700),
            "20261202-080500Z"
        );

        let primary = format_pre_migration_backup_filename(1_796_198_700, None);
        assert_eq!(primary, "PosEngine_PreMigration_20261202-080500Z.dump");
        assert!(!primary.contains(':'));

        let disambiguated = format_pre_migration_backup_filename(1_796_198_700, Some(1));
        assert_eq!(
            disambiguated,
            "PosEngine_PreMigration_20261202-080500Z-1.dump"
        );
        assert!(!disambiguated.contains(':'));
    }

    #[test]
    fn resolve_unique_backup_paths_handles_collisions_with_same_dir_temp_file() {
        let root = isolated_pg_test_dir();
        let ts = 1_796_198_700_u64;
        let first_name = format_pre_migration_backup_filename(ts, None);
        std::fs::write(root.join(&first_name), b"existing").unwrap();

        let (tmp_path, final_path) = resolve_unique_backup_paths(&root, ts);
        assert_eq!(tmp_path.parent(), Some(root.as_path()));
        assert_eq!(final_path.parent(), Some(root.as_path()));
        assert_eq!(
            final_path.file_name().unwrap().to_string_lossy(),
            "PosEngine_PreMigration_20261202-080500Z-1.dump"
        );
        assert!(
            tmp_path
                .file_name()
                .unwrap()
                .to_string_lossy()
                .ends_with(".tmp")
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn redacts_credentials_from_pg_tool_diagnostics() {
        let secret = "c".repeat(96);
        let url = format!(
            "postgresql://{MIGRATION_ROLE}:{secret}@127.0.0.1:53436/{DATABASE_NAME}?sslmode=disable"
        );
        let diag = format!(
            "Pre-migration pg_dump failed.\r\nURL={url}\r\npassword={secret}\r\n"
        );
        let redacted = redact_migration_diagnostic(&diag, &url);
        assert!(!redacted.contains(&url));
        assert!(!redacted.contains(&secret));
        assert!(redacted.contains("<redacted DATABASE_URL>"));
        assert!(redacted.contains("<redacted-password>"));
    }

    #[test]
    fn pg_client_command_clears_ambient_pg_env_and_sets_pgpassfile() {
        let pg_bin = Path::new(r"C:\ProgramData\PosEngine\postgres\runtime\pgsql\bin");
        let pgpass_path = Path::new(r"C:\Temp\posengine.pgpass.tmp");
        let command =
            configure_pg_client_command(&pg_bin.join("pg_dump.exe"), pg_bin, Some(pgpass_path));

        let envs: std::collections::HashMap<String, Option<String>> = command
            .get_envs()
            .map(|(k, v)| {
                (
                    k.to_string_lossy().into_owned(),
                    v.map(|val| val.to_string_lossy().into_owned()),
                )
            })
            .collect();

        assert_eq!(
            envs.get("PGPASSFILE").and_then(|v| v.as_deref()),
            Some(r"C:\Temp\posengine.pgpass.tmp")
        );
        assert_eq!(envs.get("LANG").and_then(|v| v.as_deref()), Some("en"));
        assert_eq!(
            envs.get("LC_MESSAGES").and_then(|v| v.as_deref()),
            Some("C")
        );
        assert_eq!(
            envs.get("PATH").and_then(|v| v.as_deref()),
            Some(r"C:\ProgramData\PosEngine\postgres\runtime\pgsql\bin")
        );
        assert!(!envs.contains_key("PGPASSWORD"));
        assert!(!envs.contains_key("DATABASE_URL"));
        assert!(!envs.contains_key("USERPROFILE"));
    }

    #[test]
    fn validate_backup_archive_rejects_missing_or_empty_dump_and_records_redacted_diagnostic() {
        let root = isolated_pg_test_dir();
        let empty_dump = root.join(".empty.dump.tmp");
        std::fs::write(&empty_dump, b"").unwrap();
        let log_path = root.join("diagnostics").join("migration-failure.log");
        let secret = "d".repeat(96);
        let url = format!(
            "postgresql://{MIGRATION_ROLE}:{secret}@127.0.0.1:53436/{DATABASE_NAME}?sslmode=disable"
        );

        let err = validate_backup_archive(
            &root.join("pg_restore.exe"),
            &root,
            &empty_dump,
            &url,
            Some(&log_path),
        )
        .unwrap_err();
        assert!(err.contains("empty archive"));
        let log_contents = std::fs::read_to_string(&log_path).unwrap();
        assert!(log_contents.contains("missing or empty (0 bytes)"));
        assert!(!log_contents.contains(&secret));

        let missing_dump = root.join("does-not-exist.tmp");
        assert!(
            validate_backup_archive(
                &root.join("pg_restore.exe"),
                &root,
                &missing_dump,
                &url,
                Some(&log_path),
            )
            .is_err()
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}
