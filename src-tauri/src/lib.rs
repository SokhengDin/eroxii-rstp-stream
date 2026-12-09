use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use socket2::{Domain, Socket, Type};
use std::collections::HashMap;
use std::env;
use std::fs;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{Manager, RunEvent, State};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::net::TcpListener;
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::{broadcast, watch, RwLock};
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
use tokio_tungstenite::tungstenite::Message;

const STALL_TIMEOUT:     Duration = Duration::from_secs(20);
const STABLE_RUN:        Duration = Duration::from_secs(60);
const RESTART_MAX_DELAY: Duration = Duration::from_secs(30);
const STOP_TIMEOUT:      Duration = Duration::from_secs(5);
const READ_CHUNK:        usize    = 32 * 1024;
const VIDEO_CHANNEL:     usize    = 100;

fn find_ffmpeg() -> String {
    if let Ok(path) = env::var("FFMPEG_PATH") {
        if std::path::Path::new(&path).exists() {
            log::info!("Using FFmpeg from FFMPEG_PATH: {}", path);
            return path;
        }
    }

    if let Ok(output) = Command::new("ffmpeg").arg("-version").output() {
        if output.status.success() {
            log::info!("Using FFmpeg from PATH");
            return "ffmpeg".to_string();
        }
    }

    let home  = dirs::home_dir().unwrap_or_default();
    let paths = vec![
        home.join("AppData/Local/Microsoft/WinGet/Links/ffmpeg.exe"),
        PathBuf::from("C:/ffmpeg/bin/ffmpeg.exe"),
        PathBuf::from("C:/Program Files/ffmpeg/bin/ffmpeg.exe"),
        home.join("scoop/apps/ffmpeg/current/bin/ffmpeg.exe"),
    ];

    let winget_base = home.join("AppData/Local/Microsoft/WinGet/Packages");
    if let Ok(entries) = fs::read_dir(&winget_base) {
        for entry in entries.flatten() {
            let dir_name = entry.file_name().to_string_lossy().to_lowercase();
            if dir_name.contains("ffmpeg") {
                if let Some(found) = search_ffmpeg_in_dir(&entry.path(), 0) {
                    log::info!("Found FFmpeg in WinGet: {}", found.display());
                    return found.to_string_lossy().to_string();
                }
            }
        }
    }

    for path in paths {
        if path.exists() {
            log::info!("Found FFmpeg at: {}", path.display());
            return path.to_string_lossy().to_string();
        }
    }

    log::warn!("FFmpeg not found, using 'ffmpeg' as fallback");
    "ffmpeg".to_string()
}

fn search_ffmpeg_in_dir(dir: &std::path::Path, depth: u32) -> Option<PathBuf> {
    if depth > 3 {
        return None;
    }

    let entries: Vec<_> = fs::read_dir(dir).ok()?.flatten().collect();

    for entry in &entries {
        let path = entry.path();
        let is_ffmpeg = path
            .file_name()
            .map(|n| n.to_string_lossy().eq_ignore_ascii_case("ffmpeg.exe"))
            .unwrap_or(false);
        if is_ffmpeg && path.is_file() {
            return Some(path);
        }
    }

    for entry in &entries {
        let path = entry.path();
        let hidden = path
            .file_name()
            .map(|n| n.to_string_lossy().starts_with('.'))
            .unwrap_or(true);
        if !hidden && path.is_dir() {
            if let Some(found) = search_ffmpeg_in_dir(&path, depth + 1) {
                return Some(found);
            }
        }
    }

    None
}

fn get_ffmpeg_path() -> String {
    use std::sync::OnceLock;
    static FFMPEG_PATH: OnceLock<String> = OnceLock::new();
    FFMPEG_PATH.get_or_init(find_ffmpeg).clone()
}

fn redact(url: &str) -> String {
    if let Some(scheme_end) = url.find("://") {
        let rest     = &url[scheme_end + 3..];
        let host_end = rest.find('/').unwrap_or(rest.len());
        if let Some(at) = rest[..host_end].rfind('@') {
            return format!("{}***@{}", &url[..scheme_end + 3], &rest[at + 1..]);
        }
    }
    url.to_string()
}

#[derive(Default)]
pub struct StreamManager {
    streams:    RwLock<HashMap<u16, StreamInfo>>,
    generation: AtomicU64,
}

struct StreamInfo {
    generation:  u64,
    rtsp_url:    String,
    shutdown_tx: watch::Sender<bool>,
    task:        Option<JoinHandle<()>>,
}

impl StreamManager {
    async fn stop(&self, ws_port: u16) -> bool {
        let info = self.streams.write().await.remove(&ws_port);
        match info {
            Some(info) => {
                shutdown_and_wait(info).await;
                true
            }
            None => false,
        }
    }

    async fn stop_all(&self) {
        let drained: Vec<StreamInfo> = self.streams.write().await.drain().map(|(_, info)| info).collect();
        futures_util::future::join_all(drained.into_iter().map(shutdown_and_wait)).await;
    }
}

async fn shutdown_and_wait(mut info: StreamInfo) {
    let _ = info.shutdown_tx.send(true);
    if let Some(task) = info.task.take() {
        if tokio::time::timeout(STOP_TIMEOUT, task).await.is_err() {
            log::warn!("Stream task did not stop within {}s", STOP_TIMEOUT.as_secs());
        }
    }
}

#[derive(Serialize, Deserialize, Clone)]
pub struct StreamStatus {
    pub port:     u16,
    pub rtsp_url: String,
    pub ws_url:   String,
    pub active:   bool,
}

#[derive(Serialize, Deserialize)]
pub struct StreamResponse {
    pub success: bool,
    pub message: String,
    pub ws_url:  Option<String>,
    pub port:    Option<u16>,
}

impl StreamResponse {
    fn failed(message: String) -> Self {
        Self { success: false, message, ws_url: None, port: None }
    }
}

fn bind_listener(ws_port: u16) -> std::io::Result<TcpListener> {
    let addr: SocketAddr = ([127, 0, 0, 1], ws_port).into();
    let socket = Socket::new(Domain::IPV4, Type::STREAM, None)?;
    #[cfg(not(windows))]
    socket.set_reuse_address(true)?;
    socket.bind(&addr.into())?;
    socket.listen(128)?;
    socket.set_nonblocking(true)?;
    TcpListener::from_std(socket.into())
}

#[tauri::command]
async fn start_stream(
    rtsp_url: String,
    ws_port: u16,
    stream_manager: State<'_, Arc<StreamManager>>,
) -> Result<StreamResponse, String> {
    log::info!("start_stream: rtsp_url={}, ws_port={}", redact(&rtsp_url), ws_port);

    let manager     = Arc::clone(stream_manager.inner());
    let mut streams = manager.streams.write().await;

    if streams.contains_key(&ws_port) {
        return Ok(StreamResponse::failed(format!("Port {} is already in use", ws_port)));
    }

    let listener = match bind_listener(ws_port) {
        Ok(listener) => listener,
        Err(e) => {
            log::error!("Cannot bind 127.0.0.1:{}: {}", ws_port, e);
            return Ok(StreamResponse::failed(format!("Cannot bind port {}: {}", ws_port, e)));
        }
    };

    let generation             = manager.generation.fetch_add(1, Ordering::Relaxed);
    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    let task_manager           = Arc::clone(&manager);
    let task_url               = rtsp_url.clone();

    let task = tokio::spawn(async move {
        run_stream_server(listener, task_url, ws_port, shutdown_rx).await;

        let mut streams = task_manager.streams.write().await;
        if streams.get(&ws_port).map(|s| s.generation) == Some(generation) {
            streams.remove(&ws_port);
        }
    });

    streams.insert(
        ws_port,
        StreamInfo {
            generation,
            rtsp_url,
            shutdown_tx,
            task: Some(task),
        },
    );

    Ok(StreamResponse {
        success: true,
        message: format!("Stream started on port {}", ws_port),
        ws_url:  Some(format!("ws://127.0.0.1:{}", ws_port)),
        port:    Some(ws_port),
    })
}

#[tauri::command]
async fn stop_stream(
    ws_port: u16,
    stream_manager: State<'_, Arc<StreamManager>>,
) -> Result<StreamResponse, String> {
    if stream_manager.stop(ws_port).await {
        Ok(StreamResponse {
            success: true,
            message: format!("Stream on port {} stopped", ws_port),
            ws_url:  None,
            port:    Some(ws_port),
        })
    } else {
        Ok(StreamResponse::failed(format!("No stream found on port {}", ws_port)))
    }
}

#[tauri::command]
async fn get_active_streams(
    stream_manager: State<'_, Arc<StreamManager>>,
) -> Result<Vec<StreamStatus>, String> {
    let streams = stream_manager.streams.read().await;
    Ok(streams
        .iter()
        .map(|(port, info)| StreamStatus {
            port:     *port,
            rtsp_url: info.rtsp_url.clone(),
            ws_url:   format!("ws://127.0.0.1:{}", port),
            active:   true,
        })
        .collect())
}

#[tauri::command]
async fn check_ffmpeg() -> Result<bool, String> {
    let ffmpeg_path = tokio::task::spawn_blocking(get_ffmpeg_path)
        .await
        .map_err(|e| e.to_string())?;
    let mut cmd = tokio::process::Command::new(&ffmpeg_path);
    cmd.arg("-version").stdout(Stdio::null()).stderr(Stdio::null());
    hide_console(&mut cmd);
    match cmd.status().await {
        Ok(status) => Ok(status.success()),
        Err(e) => {
            log::error!("FFmpeg check error ({}): {}", ffmpeg_path, e);
            Ok(false)
        }
    }
}

fn hide_console(cmd: &mut tokio::process::Command) {
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = cmd;
}

async fn run_stream_server(
    listener: TcpListener,
    rtsp_url: String,
    ws_port: u16,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    let (video_tx, _) = broadcast::channel::<Vec<u8>>(VIDEO_CHANNEL);

    let supervisor = tokio::spawn(supervise_ffmpeg(rtsp_url, ws_port, video_tx.clone(), shutdown_rx.clone()));

    loop {
        tokio::select! {
            _ = shutdown_rx.changed() => break,
            accepted = listener.accept() => match accepted {
                Ok((stream, addr)) => {
                    log::info!("[{}] WebSocket connection from {}", ws_port, addr);
                    tokio::spawn(serve_client(stream, video_tx.subscribe(), shutdown_rx.clone(), ws_port));
                }
                Err(e) => {
                    log::error!("[{}] accept error: {}", ws_port, e);
                    tokio::time::sleep(Duration::from_millis(200)).await;
                }
            }
        }
    }

    drop(listener);
    let _ = supervisor.await;
    log::info!("[{}] stream server stopped", ws_port);
}

enum PumpExit {
    Shutdown,
    Ended(String),
}

async fn supervise_ffmpeg(
    rtsp_url: String,
    ws_port: u16,
    video_tx: broadcast::Sender<Vec<u8>>,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    let ffmpeg_path = match tokio::task::spawn_blocking(get_ffmpeg_path).await {
        Ok(path) => path,
        Err(_) => return,
    };
    let mut failures: u32 = 0;

    loop {
        if *shutdown_rx.borrow() {
            return;
        }

        let started = Instant::now();
        match spawn_ffmpeg(&ffmpeg_path, &rtsp_url, ws_port) {
            Ok(mut child) => {
                log::info!("[{}] FFmpeg started (pid {:?}) for {}", ws_port, child.id(), redact(&rtsp_url));
                let exit = pump_ffmpeg(&mut child, &video_tx, &mut shutdown_rx).await;
                let _ = child.kill().await;
                match exit {
                    PumpExit::Shutdown => return,
                    PumpExit::Ended(why) => log::warn!("[{}] FFmpeg {}", ws_port, why),
                }
            }
            Err(e) => log::error!("[{}] failed to start FFmpeg ({}): {}", ws_port, ffmpeg_path, e),
        }

        if started.elapsed() >= STABLE_RUN {
            failures = 0;
        }
        let delay = Duration::from_secs(1u64 << failures.min(5)).min(RESTART_MAX_DELAY);
        failures = failures.saturating_add(1);
        log::info!("[{}] restarting FFmpeg in {}s", ws_port, delay.as_secs());

        tokio::select! {
            _ = tokio::time::sleep(delay) => {}
            _ = shutdown_rx.changed() => return,
        }
    }
}

fn spawn_ffmpeg(ffmpeg_path: &str, rtsp_url: &str, ws_port: u16) -> std::io::Result<tokio::process::Child> {
    let mut cmd = tokio::process::Command::new(ffmpeg_path);
    cmd.args([
        "-hide_banner",
        "-nostats",
        "-loglevel", "error",
        "-rtsp_transport", "tcp",
        "-fflags", "nobuffer",
        "-flags", "low_delay",
        "-i", rtsp_url,
        "-f", "mpegts",
        "-codec:v", "mpeg1video",
        "-s", "640x480",
        "-b:v", "1000k",
        "-bf", "0",
        "-q:v", "5",
        "-r", "25",
        "-an",
        "-flush_packets", "1",
        "pipe:1",
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .kill_on_drop(true);
    hide_console(&mut cmd);

    let mut child = cmd.spawn()?;

    if let Some(stderr) = child.stderr.take() {
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                log::warn!("[{}] FFmpeg: {}", ws_port, redact(&line));
            }
        });
    }

    Ok(child)
}

async fn pump_ffmpeg(
    child: &mut tokio::process::Child,
    video_tx: &broadcast::Sender<Vec<u8>>,
    shutdown_rx: &mut watch::Receiver<bool>,
) -> PumpExit {
    let Some(mut stdout) = child.stdout.take() else {
        return PumpExit::Ended("has no stdout".into());
    };
    let mut buffer = vec![0u8; READ_CHUNK];

    loop {
        tokio::select! {
            _ = shutdown_rx.changed() => return PumpExit::Shutdown,
            read = tokio::time::timeout(STALL_TIMEOUT, stdout.read(&mut buffer)) => match read {
                Err(_)        => return PumpExit::Ended(format!("sent no data for {}s", STALL_TIMEOUT.as_secs())),
                Ok(Ok(0))     => return PumpExit::Ended("exited".into()),
                Ok(Err(e))    => return PumpExit::Ended(format!("read error: {}", e)),
                Ok(Ok(n))     => {
                    let _ = video_tx.send(buffer[..n].to_vec());
                }
            }
        }
    }
}

async fn serve_client(
    stream: tokio::net::TcpStream,
    mut video_rx: broadcast::Receiver<Vec<u8>>,
    mut shutdown_rx: watch::Receiver<bool>,
    ws_port: u16,
) {
    let callback = |req: &Request, mut response: Response| {
        let wants_jsmpeg = req
            .headers()
            .get("Sec-WebSocket-Protocol")
            .and_then(|v| v.to_str().ok())
            .map(|v| v.split(',').any(|p| p.trim() == "jsmpeg"))
            .unwrap_or(false);
        if wants_jsmpeg {
            response
                .headers_mut()
                .insert("Sec-WebSocket-Protocol", "jsmpeg".parse().unwrap());
        }
        Ok(response)
    };

    let ws_stream = match tokio_tungstenite::accept_hdr_async(stream, callback).await {
        Ok(ws) => ws,
        Err(e) => {
            log::warn!("[{}] WebSocket handshake failed: {}", ws_port, e);
            return;
        }
    };

    let (mut ws_sender, mut ws_receiver) = ws_stream.split();

    let send = async {
        loop {
            match video_rx.recv().await {
                Ok(data) => {
                    if ws_sender.send(Message::Binary(data)).await.is_err() {
                        break;
                    }
                }
                Err(RecvError::Lagged(skipped)) => {
                    log::warn!("[{}] slow client skipped {} chunks", ws_port, skipped);
                }
                Err(RecvError::Closed) => break,
            }
        }
    };

    let recv = async {
        while let Some(msg) = ws_receiver.next().await {
            match msg {
                Ok(Message::Close(_)) | Err(_) => break,
                _ => {}
            }
        }
    };

    tokio::select! {
        _ = send => {}
        _ = recv => {}
        _ = shutdown_rx.changed() => {}
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    env_logger::init();

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(Arc::new(StreamManager::default()))
        .invoke_handler(tauri::generate_handler![
            start_stream,
            stop_stream,
            get_active_streams,
            check_ffmpeg
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                let manager = Arc::clone(app.state::<Arc<StreamManager>>().inner());
                tauri::async_runtime::block_on(manager.stop_all());
            }
        });
}
