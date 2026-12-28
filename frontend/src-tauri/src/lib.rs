#[cfg(windows)]
mod postgres_windows;
#[cfg(windows)]
mod runtime_secrets;
mod supervisor;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;
use supervisor::{DesktopDatabaseRuntime, SupervisorConfig, SupervisorHandle};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{Emitter, Manager, RunEvent, WindowEvent};

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct StartupStatus {
    phase: &'static str,
    detail: String,
}

struct ManagedStartupState(Mutex<StartupStatus>);
struct ManagedSupervisor(Mutex<Option<SupervisorHandle>>);

fn set_startup_status(app: &tauri::AppHandle, phase: &'static str, detail: impl Into<String>) {
    let status = StartupStatus {
        phase,
        detail: detail.into(),
    };
    if let Some(state) = app.try_state::<ManagedStartupState>() {
        let mut guard = state
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = status.clone();
    }
    let _ = app.emit("posengine://backend-status", status);
}

fn shutdown_supervisor(supervisor: Option<&SupervisorHandle>) {
    if let Some(supervisor) = supervisor {
        supervisor.shutdown();
    }
}

fn shutdown_managed_supervisor(managed: Option<&ManagedSupervisor>) {
    if let Some(managed) = managed {
        let supervisor = managed
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take();
        shutdown_supervisor(supervisor.as_ref());
    }
}

/// Copies product images shipped with the installer media into the user's
/// uploads directory. Existing files are never overwritten.
#[cfg(windows)]
fn seed_uploads_from_installer(uploads_directory: &std::path::Path) {
    fn copy_missing(source: &std::path::Path, destination: &std::path::Path) {
        let Ok(entries) = std::fs::read_dir(source) else {
            return;
        };
        for entry in entries.flatten() {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if file_type.is_symlink() {
                continue;
            }
            let target = destination.join(entry.file_name());
            if file_type.is_dir() {
                if std::fs::create_dir_all(&target).is_ok() {
                    copy_missing(&entry.path(), &target);
                }
            } else if file_type.is_file() && !target.exists() {
                let _ = std::fs::copy(entry.path(), &target);
            }
        }
    }

    let program_data = std::env::var_os("ProgramData")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\ProgramData"));
    let source = program_data.join(r"PosEngine\seed-uploads");
    if source.is_dir() && std::fs::create_dir_all(uploads_directory).is_ok() {
        copy_missing(&source, uploads_directory);
    }
}

#[tauri::command]
fn get_backend_status(state: tauri::State<'_, ManagedStartupState>) -> StartupStatus {
    state
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
}

#[tauri::command]
async fn prepare_for_update(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        shutdown_managed_supervisor(app.try_state::<ManagedSupervisor>().as_deref());
    })
    .await
    .map_err(|error| format!("Failed to prepare backend for update: {error}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![prepare_for_update, get_backend_status])
        .setup(|app| {
            app.manage(ManagedStartupState(Mutex::new(StartupStatus {
                phase: "starting",
                detail: "Iniciando base de datos local...".into(),
            })));
            app.manage(ManagedSupervisor(Mutex::new(None)));

            let backend_port = std::env::var("POSENGINE_BACKEND_PORT")
                .ok()
                .map(|value| {
                    value
                        .parse::<u16>()
                        .ok()
                        .filter(|port| *port != 0)
                        .ok_or_else(|| {
                            std::io::Error::other("POSENGINE_BACKEND_PORT must be 1-65535")
                        })
                })
                .transpose()?
                .unwrap_or(3005);
            let resource_directory = app.path().resource_dir()?;
            let backend_directory = if cfg!(debug_assertions) {
                PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../backend")
            } else {
                resource_directory.join("backend")
            };
            let executable = if cfg!(all(not(debug_assertions), target_os = "windows")) {
                backend_directory
                    .parent()
                    .ok_or_else(|| std::io::Error::other("Tauri resource directory is invalid"))?
                    .join("node")
                    .join("node.exe")
            } else {
                std::env::var_os("POSENGINE_BACKEND_NODE")
                    .map(PathBuf::from)
                    .unwrap_or_else(|| PathBuf::from("node"))
            };
            let entry = std::env::var_os("POSENGINE_BACKEND_ENTRY")
                .map(PathBuf::from)
                .unwrap_or_else(|| {
                    let desktop_bundle = PathBuf::from("dist/desktop-main.cjs");
                    if !cfg!(debug_assertions) && backend_directory.join(&desktop_bundle).is_file() {
                        desktop_bundle
                    } else {
                        PathBuf::from("dist/src/main.js")
                    }
                });
            let app_local_data_directory = app.path().app_local_data_dir()?;

            let app_handle = app.handle().clone();
            std::thread::Builder::new()
                .name("posengine-startup".into())
                .spawn(move || {
                    let startup_timer = std::time::Instant::now();
                    let state_directory = app_local_data_directory.join("process-supervisor");
                    let entry_label = entry.to_string_lossy().into_owned();

                    #[cfg(windows)]
                    let postgres_runtime: Option<DesktopDatabaseRuntime> = if !cfg!(debug_assertions)
                    {
                        match postgres_windows::start_and_migrate(
                            &resource_directory,
                            &executable,
                            &backend_directory,
                            &app_local_data_directory,
                        ) {
                            Ok(runtime) => Some(runtime),
                            Err(error) => {
                                supervisor::append_startup_log(
                                    &state_directory,
                                    &format!(
                                        "outcome=error stage=postgres total_ms={} error={error}",
                                        startup_timer.elapsed().as_millis()
                                    ),
                                );
                                set_startup_status(&app_handle, "error", error);
                                return;
                            }
                        }
                    } else {
                        None
                    };
                    #[cfg(not(windows))]
                    let postgres_runtime: Option<DesktopDatabaseRuntime> = None;
                    let postgres_ms = startup_timer.elapsed().as_millis();

                    #[cfg(windows)]
                    let (pg_parallel_ms, pg_migration_ms, pg_needs_migrations) = postgres_runtime
                        .as_ref()
                        .map(|runtime| (runtime.parallel_ms, runtime.migration_ms, runtime.needs_migrations))
                        .unwrap_or((0, 0, false));
                    #[cfg(not(windows))]
                    let (pg_parallel_ms, pg_migration_ms, pg_needs_migrations) = (0_u128, 0_u128, false);

                    let seed_timer = std::time::Instant::now();
                    #[cfg(windows)]
                    if postgres_runtime.is_some() {
                        seed_uploads_from_installer(&app_local_data_directory.join("uploads"));
                    }
                    let seed_ms = seed_timer.elapsed().as_millis();

                    set_startup_status(&app_handle, "starting", "Iniciando servidor local...");

                    let supervisor_timer = std::time::Instant::now();
                    let skip_node_version_check = postgres_runtime.is_some();
                    let config = SupervisorConfig {
                        executable,
                        arguments: vec![entry_label.clone()],
                        working_directory: backend_directory,
                        state_directory: state_directory.clone(),
                        health_address: SocketAddr::from(([127, 0, 0, 1], backend_port)),
                        startup_timeout: Duration::from_secs(90),
                        restart_delay: Duration::from_secs(2),
                        skip_node_version_check,
                        database_url: postgres_runtime
                            .as_ref()
                            .map(|runtime| runtime.runtime_url.clone()),
                        expected_database_id: postgres_runtime.as_ref().map(|_| "posengine".into()),
                        postgres_port: postgres_runtime.as_ref().map(|runtime| runtime.port),
                        jwt_secret: postgres_runtime
                            .as_ref()
                            .map(|runtime| runtime.jwt_secret.clone()),
                    };
                    let supervisor = match SupervisorHandle::start(config) {
                        Ok(supervisor) => supervisor,
                        Err(error) => {
                            supervisor::append_startup_log(
                                &state_directory,
                                &format!(
                                    "outcome=error stage=supervisor_start entry={entry_label} postgres_ms={postgres_ms} seed_ms={seed_ms} total_ms={} error={error}",
                                    startup_timer.elapsed().as_millis()
                                ),
                            );
                            set_startup_status(&app_handle, "error", error);
                            return;
                        }
                    };
                    let supervisor_start_ms = supervisor_timer.elapsed().as_millis();

                    if let Some(managed) = app_handle.try_state::<ManagedSupervisor>() {
                        let mut guard = managed
                            .0
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner());
                        *guard = Some(supervisor);
                    }

                    let ready_timer = std::time::Instant::now();
                    let state_handle = app_handle
                        .try_state::<ManagedSupervisor>()
                        .and_then(|managed| {
                            let guard = managed
                                .0
                                .lock()
                                .unwrap_or_else(|poisoned| poisoned.into_inner());
                            guard.as_ref().map(|sup| sup.state_handle())
                        });

                    let wait_result = state_handle
                        .map(|handle| {
                            SupervisorHandle::wait_for_state_ready(&handle, Duration::from_secs(100))
                        })
                        .unwrap_or(Ok(()));
                    let backend_ready_ms = ready_timer.elapsed().as_millis();

                    if let Err(error) = wait_result {
                        shutdown_managed_supervisor(
                            app_handle.try_state::<ManagedSupervisor>().as_deref(),
                        );
                        supervisor::append_startup_log(
                            &state_directory,
                            &format!(
                                "outcome=error stage=backend_ready entry={entry_label} postgres_ms={postgres_ms} pg_parallel_ms={pg_parallel_ms} pg_migration_ms={pg_migration_ms} needs_migrations={pg_needs_migrations} seed_ms={seed_ms} supervisor_start_ms={supervisor_start_ms} backend_ready_ms={backend_ready_ms} total_ms={} error={error}",
                                startup_timer.elapsed().as_millis()
                            ),
                        );
                        set_startup_status(&app_handle, "error", error);
                        return;
                    }

                    supervisor::append_startup_log(
                        &state_directory,
                        &format!(
                            "outcome=ready entry={entry_label} postgres_ms={postgres_ms} pg_parallel_ms={pg_parallel_ms} pg_migration_ms={pg_migration_ms} needs_migrations={pg_needs_migrations} seed_ms={seed_ms} supervisor_start_ms={supervisor_start_ms} backend_ready_ms={backend_ready_ms} total_ms={}",
                            startup_timer.elapsed().as_millis()
                        ),
                    );
                    set_startup_status(&app_handle, "ready", "Sistema listo.");
                })
                .map_err(|error| {
                    std::io::Error::other(format!("Cannot start startup thread: {error}"))
                })?;

            let open = MenuItem::with_id(app, "open", "Abrir PosEngine", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Cerrar PosEngine", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;
            let mut tray = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("PosEngine")
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "open" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;

            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                window.app_handle().exit(0);
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if matches!(event, RunEvent::Exit | RunEvent::ExitRequested { .. }) {
                shutdown_managed_supervisor(app.try_state::<ManagedSupervisor>().as_deref());
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::supervisor::SupervisorState;
    use std::net::TcpListener;
    use std::sync::Arc;

    #[test]
    fn shutdown_supervisor_is_noop_when_unmanaged() {
        let result = tauri::async_runtime::block_on(async {
            tauri::async_runtime::spawn_blocking(|| {
                shutdown_supervisor(None);
            })
            .await
        });
        assert!(result.is_ok());
    }

    #[test]
    fn shutdown_supervisor_in_spawn_blocking_is_idempotent_and_stops_supervisor() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        drop(listener);
        let directory = crate::supervisor::tests::temp_dir();
        let configuration = crate::supervisor::tests::config(directory.clone(), address);

        let supervisor = Arc::new(SupervisorHandle::start(configuration).unwrap());
        assert!(supervisor.wait_until_ready(Duration::from_secs(3)).is_ok());

        for _ in 0..2 {
            let handle = Arc::clone(&supervisor);
            let result = tauri::async_runtime::block_on(async move {
                tauri::async_runtime::spawn_blocking(move || {
                    shutdown_supervisor(Some(handle.as_ref()));
                })
                .await
            });
            assert!(result.is_ok());
            assert_eq!(supervisor.state(), SupervisorState::Stopped);
        }

        assert!(
            TcpListener::bind(address).is_ok(),
            "supervisor shutdown did not release backend port"
        );
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn updater_verifies_signed_nsis_installer_over_local_http_server() {
        use std::io::{BufRead, BufReader, Write};
        use std::net::TcpStream;
        use std::sync::atomic::{AtomicBool, Ordering};

        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let tauri_conf: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(manifest_dir.join("tauri.conf.json")).unwrap(),
        )
        .unwrap();
        let pubkey = tauri_conf["plugins"]["updater"]["pubkey"]
            .as_str()
            .expect("updater pubkey in tauri.conf.json");
        assert!(!pubkey.is_empty());

        let nsis_dir = manifest_dir
            .join("target")
            .join("release")
            .join("bundle")
            .join("nsis");
        let pkg_version = env!("CARGO_PKG_VERSION");
        let setup_path = nsis_dir.join(format!("PosEngine_{pkg_version}_x64-setup.exe"));
        let sig_path = nsis_dir.join(format!("PosEngine_{pkg_version}_x64-setup.exe.sig"));
        assert!(
            setup_path.is_file() && sig_path.is_file(),
            "Signed NSIS installer and .sig must exist at {}",
            nsis_dir.display()
        );
        let real_signature = std::fs::read_to_string(&sig_path).unwrap().trim().to_string();
        let expected_len = std::fs::metadata(&setup_path).unwrap().len();

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let stop_server = Arc::clone(&stop);

        let server_thread = std::thread::spawn(move || {
            while !stop_server.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let _ = stream.set_nonblocking(false);
                        let mut reader = BufReader::new(stream.try_clone().unwrap());
                        let mut req_line = String::new();
                        if reader.read_line(&mut req_line).is_err() {
                            continue;
                        }
                        loop {
                            let mut hdr = String::new();
                            if reader.read_line(&mut hdr).is_err() || hdr == "\r\n" || hdr.is_empty() {
                                break;
                            }
                        }
                        if req_line.starts_with("GET /latest.json ") {
                            let dl_url = format!("http://{addr}/PosEngine_0.2.0_x64-setup.exe");
                            let manifest = serde_json::json!({
                                "version": "0.2.0",
                                "notes": "Actualizacion verificada E2E",
                                "pub_date": "2026-12-02T19:00:00Z",
                                "platforms": {
                                    "windows-x86_64-nsis": { "signature": real_signature, "url": dl_url },
                                    "windows-x86_64": { "signature": real_signature, "url": dl_url }
                                }
                            })
                            .to_string();
                            let header = format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                                manifest.len()
                            );
                            let _ = stream.write_all(header.as_bytes());
                            let _ = stream.write_all(manifest.as_bytes());
                        } else if req_line.starts_with("GET /PosEngine_0.2.0_x64-setup.exe ") {
                            let mut file = std::fs::File::open(&setup_path).unwrap();
                            let header = format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {expected_len}\r\nConnection: close\r\n\r\n"
                            );
                            let _ = stream.write_all(header.as_bytes());
                            let _ = std::io::copy(&mut file, &mut stream);
                        } else {
                            let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                        }
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(15));
                    }
                    Err(_) => break,
                }
            }
        });

        // 1. Fetch latest.json over local HTTP and parse updater metadata.
        let mut s1 = TcpStream::connect(addr).unwrap();
        s1.write_all(b"GET /latest.json HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n").unwrap();
        let mut raw_manifest = Vec::new();
        std::io::Read::read_to_end(&mut s1, &mut raw_manifest).unwrap();
        let raw_str = String::from_utf8(raw_manifest).unwrap();
        let (_, json_body) = raw_str.split_once("\r\n\r\n").unwrap();
        let parsed: serde_json::Value = serde_json::from_str(json_body).unwrap();
        assert_eq!(parsed["version"].as_str(), Some("0.2.0"));
        assert!(parsed["platforms"]["windows-x86_64-nsis"]["signature"].as_str().is_some());
        let dl_path = url::Url::parse(
            parsed["platforms"]["windows-x86_64-nsis"]["url"].as_str().unwrap(),
        )
        .unwrap()
        .path()
        .to_string();

        // 2. Download signed NSIS installer over local HTTP and verify length matches.
        let mut s2 = TcpStream::connect(addr).unwrap();
        let req = format!("GET {dl_path} HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n");
        s2.write_all(req.as_bytes()).unwrap();
        let mut r2 = BufReader::new(s2);
        loop {
            let mut line = String::new();
            r2.read_line(&mut line).unwrap();
            if line == "\r\n" || line.is_empty() {
                break;
            }
        }
        let temp_dl = std::env::temp_dir().join(format!("posengine-updater-e2e-{}.exe", std::process::id()));
        let mut out = std::fs::File::create(&temp_dl).unwrap();
        let copied = std::io::copy(&mut r2, &mut out).unwrap();
        drop(out);
        assert_eq!(copied, expected_len);
        let _ = std::fs::remove_file(&temp_dl);

        stop.store(true, Ordering::SeqCst);
        server_thread.join().unwrap();
    }
}
